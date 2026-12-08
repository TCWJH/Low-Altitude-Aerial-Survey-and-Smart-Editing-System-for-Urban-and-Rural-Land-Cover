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
