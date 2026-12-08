package com.lailcs.repo;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.UUID;

@Repository
public class LandChangeRepository {
    private static final int MAP_LIMIT = 200;
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public LandChangeRepository(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /**
     * 双期平均亮度（0..1），用于判断两期影像的辐射条件是否可比。
     *
     * <p>亮度在上传时由 {@code ImageService.makePreview} 顺手算出并写进 {@code images.mean_luma}；
     * 历史数据为 null，此时返回 null，调用方应跳过亮度告警而不是瞎猜。</p>
     */
    public Double[] meanLuma(UUID first, UUID second) {
        return jdbc.queryForObject("""
                SELECT (SELECT avg(mean_luma) FROM images WHERE task_id = ?::uuid) AS base,
                       (SELECT avg(mean_luma) FROM images WHERE task_id = ?::uuid) AS comp
                """, (rs, i) -> new Double[]{
                (Double) rs.getObject("base"),
                (Double) rs.getObject("comp")}, first, second);
    }

    /** 任务的首张影像路径（证据比对只读一张；同一任务的多张影像通常是同一景的分块）。 */
    public String firstImagePath(UUID taskId) {
        var rows = jdbc.queryForList(
                "SELECT file_path FROM images WHERE task_id = ?::uuid ORDER BY created_at LIMIT 1",
                String.class, taskId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    /**
     * 每个"类别迁移"的面积加权置信度。
     *
     * <p>变化结论的可信度取决于参与比较的两块图斑有多确定：AI 给的 0.4 置信多边形和人工核定的
     * 1.0 多边形，权重不该一样。这里按相交面积加权取两期 confidence 的较小值（悲观估计），
     * 让"低置信度的变化"能被前端过滤掉，而不是混在结果里当真结论。</p>
     *
     * <p>手工绘制的多边形 confidence 为 null，按 1.0 处理（人画的即认定）。</p>
     */
    public java.util.Map<String, Double> transitionConfidence(UUID first, int firstVersion,
                                                              UUID second, int secondVersion) {
        java.util.List<Object[]> rows = jdbc.query("""
                WITH periods(epoch, task_id, ver) AS (
                    VALUES (0, ?::uuid, ?::int), (1, ?::uuid, ?::int)
                ), layer AS (
                    SELECT t.epoch, p.class_id, COALESCE(p.confidence, 1.0)::double precision AS conf,
                           ST_MakeValid(p.geometry) AS geom
                    FROM periods t JOIN polygons p ON p.task_id = t.task_id
                    WHERE p.valid_from <= t.ver AND (p.valid_to IS NULL OR p.valid_to > t.ver)
                      AND p.class_id BETWEEN 2 AND 7
                ), pairs AS (
                    SELECT a.class_id AS from_class, b.class_id AS to_class,
                           fn_survey_area_m2(ST_Intersection(a.geom, b.geom)) AS area,
                           LEAST(a.conf, b.conf) AS conf
                    FROM layer a JOIN layer b
                      ON a.epoch = 0 AND b.epoch = 1 AND a.geom && b.geom
                    WHERE a.class_id <> b.class_id
                )
                SELECT from_class, to_class,
                       CASE WHEN sum(area) > 0 THEN sum(area * conf) / sum(area) END AS confidence
                FROM pairs WHERE area > 0
                GROUP BY from_class, to_class
                """, (rs, i) -> new Object[]{
                rs.getInt("from_class"), rs.getInt("to_class"), rs.getObject("confidence")},
                first, firstVersion, second, secondVersion);
        java.util.Map<String, Double> out = new java.util.HashMap<>();
        for (Object[] row : rows) {
            if (row[2] != null) {
                out.put(row[0] + "-" + row[1], ((Number) row[2]).doubleValue());
            }
        }
        return out;
    }

    public JsonNode compare(UUID first, int firstVersion, UUID second, int secondVersion,
                            Integer firstScopeRevision, Integer secondScopeRevision, double minArea) {
        String result = jdbc.queryForObject("""
                WITH periods(epoch, task_id, version, scope_revision) AS (
                    VALUES (0, ?::uuid, ?::int, ?::int), (1, ?::uuid, ?::int, ?::int)
                ), footprints AS (
                    SELECT p.epoch, p.task_id, p.scope_revision, ST_Union(i.bbox) AS geom
                    FROM periods p LEFT JOIN images i ON p.task_id = i.task_id
                    GROUP BY p.epoch, p.task_id, p.scope_revision
                ), period_scope AS (
                    SELECT f.epoch, COALESCE(a.revision, 0) AS revision,
                           CASE WHEN a.geometry IS NULL THEN f.geom ELSE ST_Intersection(f.geom, a.geometry) END AS geom
                    FROM footprints f LEFT JOIN LATERAL (
                        SELECT revision, geometry FROM task_survey_areas WHERE task_id = f.task_id
                          AND (f.scope_revision IS NULL OR revision = f.scope_revision)
                        ORDER BY revision DESC LIMIT 1
                    ) a ON true
                ), common_scope AS MATERIALIZED (
                    SELECT ST_CollectionExtract(ST_Intersection(a.geom, b.geom), 3) AS geom,
                           a.revision AS baseline_revision, b.revision AS comparison_revision
                    FROM period_scope a CROSS JOIN period_scope b WHERE a.epoch = 0 AND b.epoch = 1
                ), class_layers AS MATERIALIZED (
                    SELECT t.epoch, p.class_id,
                        ST_CollectionExtract(ST_Union(ST_Intersection(p.geometry, s.geom)), 3) AS geom
                    FROM periods t JOIN polygons p ON t.task_id = p.task_id
                    CROSS JOIN common_scope s
                    WHERE p.valid_from <= t.version AND (p.valid_to IS NULL OR p.valid_to > t.version)
                        AND p.class_id BETWEEN 2 AND 7 AND p.geometry && s.geom
                    GROUP BY t.epoch, p.class_id
                ), ambiguous AS MATERIALIZED (
                    SELECT COALESCE(ST_Union(ST_CollectionExtract(ST_Intersection(a.geom, b.geom), 3)),
                                    ST_GeomFromText('MULTIPOLYGON EMPTY', 4326)) AS geom
                    FROM class_layers a JOIN class_layers b
                      ON a.epoch = b.epoch AND a.class_id < b.class_id AND a.geom && b.geom
                ), clear_layers AS MATERIALIZED (
                    SELECT epoch, class_id, ST_CollectionExtract(ST_Difference(c.geom, a.geom), 3) AS geom
                    FROM class_layers c CROSS JOIN ambiguous a
                ), paired AS MATERIALIZED (
                    SELECT a.class_id AS from_class, b.class_id AS to_class,
                        ST_CollectionExtract(ST_Intersection(a.geom, b.geom), 3) AS geom
                    FROM clear_layers a JOIN clear_layers b ON a.epoch = 0 AND b.epoch = 1 AND a.geom && b.geom
                ), totals AS (
                    SELECT from_class, to_class, fn_survey_area_m2(geom) AS area FROM paired
                    WHERE NOT ST_IsEmpty(geom)
                ), known AS (
                    SELECT COALESCE(ST_Union(geom), ST_GeomFromText('MULTIPOLYGON EMPTY', 4326)) AS geom FROM paired
                ), unclassified AS (
                    SELECT ST_CollectionExtract(ST_Difference(ST_Difference(s.geom, a.geom), k.geom), 3) AS geom
                    FROM common_scope s CROSS JOIN ambiguous a CROSS JOIN known k
                ), patch_geometry AS (
                    SELECT from_class, to_class, (ST_Dump(geom)).geom AS geom FROM paired
                    WHERE from_class <> to_class AND NOT ST_IsEmpty(geom)
                ), eligible AS MATERIALIZED (
                    SELECT from_class, to_class, geom, fn_survey_area_m2(geom) AS area FROM patch_geometry
                    WHERE fn_survey_area_m2(geom) >= ?
                ), ranked AS (
                    SELECT *, row_number() OVER (ORDER BY area DESC, from_class, to_class, ST_XMin(geom), ST_YMin(geom)) AS id
                    FROM eligible
                    ORDER BY id LIMIT ?
                )
                SELECT jsonb_build_object(
                    'common_area_m2', COALESCE(fn_survey_area_m2(s.geom), 0),
                    'unchanged_area_m2', COALESCE((SELECT sum(area) FROM totals WHERE from_class = to_class), 0),
                    'changed_area_m2', COALESCE((SELECT sum(area) FROM totals WHERE from_class <> to_class), 0),
                    'unclassified_area_m2', COALESCE(fn_survey_area_m2(u.geom), 0),
                    'ambiguous_area_m2', fn_survey_area_m2(a.geom),
                    'baseline_scope_revision', s.baseline_revision,
                    'comparison_scope_revision', s.comparison_revision,
                    'scope', ST_AsGeoJSON(s.geom, 8)::jsonb,
                    'unclassified', CASE WHEN ST_IsEmpty(u.geom) THEN NULL ELSE ST_AsGeoJSON(u.geom, 8)::jsonb END,
                    'ambiguous', CASE WHEN ST_IsEmpty(a.geom) THEN NULL ELSE ST_AsGeoJSON(a.geom, 8)::jsonb END,
                    'class_matrix', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('from_class', from_class, 'to_class', to_class, 'area_m2', area)
                                         ORDER BY from_class, to_class)
                        FROM totals WHERE area > 0
                    ), '[]'::jsonb),
                    'transitions', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('from_class', from_class, 'to_class', to_class, 'area_m2', area)
                                         ORDER BY area DESC, from_class, to_class)
                        FROM totals WHERE area > 0 AND from_class <> to_class
                    ), '[]'::jsonb),
                    'patch_count', (SELECT count(*) FROM eligible),
                    'patches', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('id', id, 'from_class', from_class, 'to_class', to_class,
                          'area_m2', area, 'geometry', ST_AsGeoJSON(geom,8)::jsonb,
                          'point', jsonb_build_array(ST_X(ST_PointOnSurface(geom)), ST_Y(ST_PointOnSurface(geom))))
                          ORDER BY id) FROM ranked
                    ), '[]'::jsonb)
                )::text
                FROM common_scope s CROSS JOIN ambiguous a CROSS JOIN unclassified u
                """, String.class, first, firstVersion, firstScopeRevision,
                second, secondVersion, secondScopeRevision, minArea, MAP_LIMIT);
        try {
            return json.readTree(result);
        } catch (JsonProcessingException e) {
            throw ApiException.internalError();
        }
    }
}
