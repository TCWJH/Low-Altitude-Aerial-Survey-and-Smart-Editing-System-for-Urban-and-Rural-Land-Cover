package com.lailcs.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * polygons 表访问 + 存储过程调用。
 *
 * <p>空间版本化模型：同一 feature_id 在不同版本有不同行，用 valid_from / valid_to 划定有效区间。
 * 只有一个"当前有效"行（valid_to IS NULL），由部分唯一索引 uq_polygons_current 保证。
 */
@Repository
public class PolygonRepository {

    /** 查询某一版本快照用的一行。 */
    public record FeatureRow(UUID featureId, int classId, Double confidence, String source, double areaM2,
                             int validFrom, String reason, java.time.OffsetDateTime modifiedAt,
                             UUID modById, String modByUsername, String geomJson) {
    }

    /** 存储过程 sp_commit_version 的返回。 */
    public record CommitResult(int version, List<UUID> affectedIds) {
    }

    public record ImportCheck(int number, boolean intersectsImagery, boolean duplicate) {}

    private static final RowMapper<FeatureRow> MAP = (rs, i) -> new FeatureRow(
            rs.getObject("feature_id", UUID.class),
            rs.getInt("class_id"),
            // confidence 是 real 列（PostgreSQL real → JDBC Float），强转 Double 会 ClassCastException，
            // 这里统一走 Number.doubleValue()，两种类型都能吃。
            rs.getObject("confidence") == null ? null : ((Number) rs.getObject("confidence")).doubleValue(),
            rs.getString("source"),
            rs.getDouble("area_m2"),
            rs.getInt("valid_from"),
            rs.getString("reason"),
            rs.getObject("modified_at", java.time.OffsetDateTime.class),
            rs.getObject("mod_by_id", UUID.class),
            rs.getString("mod_by_username"),
            rs.getString("geom_json"));

    private final JdbcTemplate jdbc;

    public PolygonRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 取某版本的有效图斑（可选 bbox 相交、类别过滤）。 */
    public List<FeatureRow> listByVersion(UUID taskId, int version, double[] bbox, List<Integer> classIds) {
        return listByVersion(taskId, version, bbox, classIds, 0, 0);
    }

    /**
     * 取某版本的有效图斑，支持"简化 + 截断"以控制响应体大小。
     *
     * <p>为什么需要：一景 8000×6000 航片做 512 切片分割，图斑可以达到两三万个，
     * 每个图斑几百个顶点的 GeoJSON 一次就是几十 MB —— 浏览器和 Leaflet 都会卡死。
     * {@code simplifyMeters} 用 {@code ST_SimplifyPreserveTopology}（保证不自相交），
     * {@code limit} 只是兜底保护，前端应配合 bbox 分块拉取。</p>
     *
     * @param simplifyMeters 简化容差（米，按 3857 近似）；≤ 0 表示不简化
     * @param limit          最多返回多少条；≤ 0 表示不限
     */
    public List<FeatureRow> listByVersion(UUID taskId, int version, double[] bbox, List<Integer> classIds,
                                          double simplifyMeters, int limit) {
        List<Object> args = new ArrayList<>(List.of(taskId, version, version));
        StringBuilder sql = new StringBuilder("""
                SELECT p.feature_id, p.class_id, p.confidence, p.source,
                       ROUND(fn_area_m2(p.geometry)::numeric, 2)::float8 AS area_m2,
                       p.valid_from, p.reason, p.modified_at,
                       u.id AS mod_by_id, u.username AS mod_by_username,
                """);
        // 简化只作用于下发的几何；面积仍按原始几何算，避免"看得见的多边形"和"统计出来的面积"对不上
        if (simplifyMeters > 0) {
            sql.append("""
                       ST_AsGeoJSON(
                           ST_Transform(ST_SimplifyPreserveTopology(ST_Transform(p.geometry, 3857), ?), 4326), 7
                       )::text AS geom_json
                    """);
            args.add(0, simplifyMeters);
        } else {
            sql.append("       ST_AsGeoJSON(p.geometry, 7)::text AS geom_json\n");
        }
        sql.append("""
                FROM polygons p
                LEFT JOIN users u ON u.id = p.modified_by
                WHERE p.task_id = ?::uuid
                  AND p.valid_from <= ?
                  AND (p.valid_to IS NULL OR p.valid_to > ?)
                """);
        if (bbox != null) {
            sql.append(" AND ST_Intersects(p.geometry, ST_MakeEnvelope(?, ?, ?, ?, 4326))");
            args.add(bbox[0]);
            args.add(bbox[1]);
            args.add(bbox[2]);
            args.add(bbox[3]);
        }
        if (classIds != null && !classIds.isEmpty()) {
            sql.append(" AND p.class_id = ANY(?::smallint[])");
            args.add(toPgIntArray(classIds));
        }
        sql.append(" ORDER BY p.feature_id");
        if (limit > 0) {
            sql.append(" LIMIT ?");
            args.add(limit);
        }
        return jdbc.query(sql.toString(), MAP, args.toArray());
    }

    /** 单个要素（写操作返回体里要用）。 */
    public Optional<FeatureRow> findCurrent(UUID featureId) {
        return jdbc.query("""
                SELECT p.feature_id, p.class_id, p.confidence, p.source,
                       ROUND(fn_area_m2(p.geometry)::numeric, 2)::float8 AS area_m2,
                       p.valid_from, p.reason, p.modified_at,
                       u.id AS mod_by_id, u.username AS mod_by_username,
                       ST_AsGeoJSON(p.geometry, 7)::text AS geom_json
                FROM polygons p
                LEFT JOIN users u ON u.id = p.modified_by
                WHERE p.feature_id = ? AND p.valid_to IS NULL
                """, MAP, featureId).stream().findFirst();
    }

    /** 对外暴露的 ID 是 feature_id，不是行主键 id —— 这里只用于反查任务。 */
    public Optional<UUID> taskIdOfFeature(UUID featureId) {
        List<UUID> ids = jdbc.queryForList(
                "SELECT task_id FROM polygons WHERE feature_id = ? AND valid_to IS NULL LIMIT 1",
                UUID.class, featureId);
        return ids.stream().findFirst();
    }

    /** 批量核对与影像相交的面积，以及与当前成果或文件内前序要素完全相同的几何。 */
    public List<ImportCheck> checkImport(UUID taskId, String operations) {
        return jdbc.query("""
                WITH candidates AS MATERIALIZED (
                    SELECT ordinal, ST_Force2D(ST_GeomFromGeoJSON(op->'geometry')) AS geom
                    FROM jsonb_array_elements(?::jsonb) WITH ORDINALITY AS features(op, ordinal)
                )
                SELECT c.ordinal,
                    EXISTS (SELECT 1 FROM images i WHERE i.task_id = ?
                        AND i.bbox && c.geom AND ST_Relate(i.bbox, c.geom, '2********')),
                    EXISTS (SELECT 1 FROM polygons p WHERE p.task_id = ? AND p.valid_to IS NULL
                        AND p.geometry && c.geom AND ST_Equals(p.geometry, c.geom))
                    OR EXISTS (SELECT 1 FROM candidates before WHERE before.ordinal < c.ordinal
                        AND before.geom && c.geom AND ST_Equals(before.geom, c.geom))
                FROM candidates c ORDER BY c.ordinal
                """, (rs, row) -> new ImportCheck(rs.getInt(1), rs.getBoolean(2), rs.getBoolean(3)),
                operations, taskId, taskId);
    }

    /**
     * 调用 sp_commit_version 提交一批操作（create / update / delete），返回新版本号与受影响图斑。
     *
     * @param ops JSON 数组文本，形如 [{"op":"create","class_id":2,"geometry":{...},"reason":"...","clip":false}]
     */
    public CommitResult commit(UUID taskId, Integer baseVersion, String changeType, String changeLog,
                               UUID userId, String opsJson) {
        Map<String, Object> row = jdbc.queryForMap("""
                SELECT o_version, o_affected
                FROM sp_commit_version(?::uuid, ?, ?, ?, ?::uuid, ?::jsonb)
                """, taskId.toString(), baseVersion, changeType, changeLog,
                userId == null ? null : userId.toString(), opsJson);
        int version = ((Number) row.get("o_version")).intValue();
        List<UUID> affected = readUuidArray(row.get("o_affected"));
        return new CommitResult(version, affected);
    }

    public int restore(UUID taskId, int baseVersion, int targetVersion, UUID userId, String reason) {
        Integer v = jdbc.queryForObject(
                "SELECT sp_restore_version(?::uuid, ?, ?, ?::uuid, ?)",
                Integer.class, taskId.toString(), baseVersion, targetVersion,
                userId == null ? null : userId.toString(), reason);
        return v == null ? 0 : v;
    }

    private static String toPgIntArray(List<Integer> values) {
        StringBuilder sb = new StringBuilder("{");
        for (int i = 0; i < values.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append(values.get(i));
        }
        return sb.append('}').toString();
    }

    @SuppressWarnings("unchecked")
    private static List<UUID> readUuidArray(Object value) {
        if (value == null) {
            return List.of();
        }
        if (value instanceof java.sql.Array arr) {
            try {
                Object[] raw = (Object[]) arr.getArray();
                List<UUID> out = new ArrayList<>(raw.length);
                for (Object o : raw) {
                    out.add(o instanceof UUID u ? u : UUID.fromString(String.valueOf(o)));
                }
                return out;
            } catch (java.sql.SQLException e) {
                throw new IllegalStateException("读取 affected_ids 失败", e);
            }
        }
        if (value instanceof Object[] raw) {
            List<UUID> out = new ArrayList<>(raw.length);
            for (Object o : raw) {
                out.add(o instanceof UUID u ? u : UUID.fromString(String.valueOf(o)));
            }
            return out;
        }
        if (value instanceof java.util.Collection<?> col) {
            List<UUID> out = new ArrayList<>(col.size());
            for (Object o : col) {
                out.add(o instanceof UUID u ? u : UUID.fromString(String.valueOf(o)));
            }
            return out;
        }
        return List.of();
    }
}
