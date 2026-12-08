package com.lailcs.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 统计访问：只走存储过程 sp_recalc_task_stats，面积一律用 fn_area_m2（椭球面积）。
 * 禁止在 Java 里自行计算面积——这是团队硬约定。
 */
@Repository
public class StatsRepository {

    /** 存储过程返回的一行（固定 7 行，class_id 1..7，classes 无数据时为 0）。 */
    public record StatsRow(int classId, double areaM2, double areaMu, long polygonCount) {
    }

    /**
     * 覆盖度：调查范围（任务的最新范围修订，没有则用影像外接矩形）里有多少被图斑覆盖。
     *
     * <p>为什么需要：只报"7 类面积各多少"会给人错觉——图斑加起来可能只占调查区的一半，
     * 剩下的是"没被分割出来的空洞"。把 uncovered 与 coverage_ratio 一起报出来，
     * 才算把面积口径闭合（原实现里未分类面积能占到 90%）。</p>
     */
    public record CoverageRow(double scopeAreaM2, double coveredAreaM2) {
    }

    public CoverageRow coverage(UUID taskId, Integer version, double[] bbox) {
        // 子查询里没有 t 的 FROM 作用域，所以版本号用标量子查询取，而不是直接写 t.current_version
        String versionExpr = "(SELECT COALESCE(?, current_version) FROM t)";
        String scopeExpr = """
                COALESCE(
                    (SELECT ST_Union(a.geometry) FROM task_survey_areas a
                      WHERE a.task_id = t.id AND a.revision = (
                          SELECT max(revision) FROM task_survey_areas WHERE task_id = t.id)),
                    t.bbox::geometry)
                """;
        // 注意：不能用 "CASE WHEN ? IS NULL" 这种写法——参数没带类型时 PostgreSQL 会报
        // "could not determine data type of parameter"，所以按 bbox 是否为空拼两条 SQL。
        String scopeSelect = bbox == null
                ? "SELECT " + scopeExpr + " AS geom FROM t"
                : "SELECT ST_Intersection(" + scopeExpr + ", ST_MakeEnvelope(?, ?, ?, ?, 4326)) AS geom FROM t";
        String sql = """
                WITH t AS (SELECT id, current_version, bbox FROM tasks WHERE id = ?::uuid),
                     scope AS (%s)
                SELECT COALESCE(fn_area_m2(scope.geom), 0) AS scope_m2,
                       COALESCE((
                           SELECT fn_area_m2(ST_Intersection(ST_Union(p.geometry), scope.geom))
                             FROM polygons p
                            WHERE p.task_id = ?::uuid
                              AND p.valid_from <= %s
                              AND (p.valid_to IS NULL OR p.valid_to > %s)
                       ), 0) AS covered_m2
                  FROM scope
                """.formatted(scopeSelect, versionExpr, versionExpr);
        List<Object> args = new ArrayList<>();
        args.add(taskId.toString());
        if (bbox != null) {
            args.add(bbox[0]);
            args.add(bbox[1]);
            args.add(bbox[2]);
            args.add(bbox[3]);
        }
        args.add(taskId.toString());
        args.add(version);
        args.add(version);
        return jdbc.query(sql, rs -> {
            if (!rs.next()) {
                return new CoverageRow(0, 0);
            }
            return new CoverageRow(rs.getDouble("scope_m2"), rs.getDouble("covered_m2"));
        }, args.toArray());
    }

    private static final RowMapper<StatsRow> MAP = (rs, i) -> new StatsRow(
            rs.getInt("class_id"),
            rs.getDouble("area_m2"),
            rs.getDouble("area_mu"),
            rs.getLong("polygon_count"));

    private final JdbcTemplate jdbc;

    public StatsRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * @param version 为空则统计当前版本
     * @param bbox    [minLon,minLat,maxLon,maxLat]，为空不裁剪
     * @param ids     只统计这些 feature_id，为空不限制
     */
    public List<StatsRow> recalc(UUID taskId, Integer version, double[] bbox, List<UUID> ids) {
        List<Object> args = new ArrayList<>();
        args.add(taskId.toString());
        args.add(version);

        String bboxExpr;
        if (bbox != null) {
            bboxExpr = "ST_MakeEnvelope(?, ?, ?, ?, 4326)";
            args.add(bbox[0]);
            args.add(bbox[1]);
            args.add(bbox[2]);
            args.add(bbox[3]);
        } else {
            bboxExpr = "NULL::geometry";
        }

        String idsExpr;
        if (ids != null && !ids.isEmpty()) {
            idsExpr = "?::uuid[]";
            args.add(toPgUuidArray(ids));
        } else {
            idsExpr = "NULL::uuid[]";
        }

        return jdbc.query("""
                        SELECT class_id, area_m2::float8 AS area_m2, area_mu::float8 AS area_mu, polygon_count
                        FROM sp_recalc_task_stats(?::uuid, ?, %s, %s)
                        """.formatted(bboxExpr, idsExpr),
                MAP, args.toArray());
    }

    /** 任务当前版本号（响应里要回填 version 字段）。 */
    public Integer currentVersion(UUID taskId) {
        return jdbc.query("SELECT current_version FROM tasks WHERE id = ?::uuid",
                rs -> rs.next() ? rs.getInt(1) : null, taskId.toString());
    }

    private static String toPgUuidArray(List<UUID> ids) {        StringBuilder sb = new StringBuilder("{");
        for (int i = 0; i < ids.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append(ids.get(i));
        }
        return sb.append('}').toString();
    }
}
