package com.lailcs.repo;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.UUID;

@Repository
public class SurveyAreaRepository {
    public record Boundary(int revision, JsonNode geometry, Double areaM2, OffsetDateTime updatedAt) {}
    public record Quality(int version, int revision, double scopeM2, double coveredM2,
                          double gapM2, double overlapM2, double outsideM2,
                          JsonNode gaps, JsonNode overlaps, JsonNode outside) {}

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public SurveyAreaRepository(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public Boundary latest(UUID taskId) {
        return jdbc.query("""
                SELECT revision, ST_AsGeoJSON(geometry, 9), fn_survey_area_m2(geometry), updated_at
                FROM task_survey_areas WHERE task_id = ? ORDER BY revision DESC LIMIT 1
                """, (rs, i) -> new Boundary(rs.getInt(1), geometry(rs.getString(2)),
                rs.getDouble(3), rs.getObject(4, OffsetDateTime.class)), taskId)
                .stream().findFirst().orElse(new Boundary(0, null, null, null));
    }

    public void insert(UUID taskId, int revision, String wkt, UUID user) {
        int count = jdbc.update("""
                WITH boundary AS (SELECT ST_GeomFromText(?, 4326) AS geom)
                INSERT INTO task_survey_areas(task_id, revision, geometry, updated_by)
                SELECT ?, ?, geom, ? FROM boundary
                WHERE EXISTS (SELECT 1 FROM images WHERE task_id = ?
                              AND bbox && geom AND ST_Relate(bbox, geom, '2********'))
                """, wkt, taskId, revision, user, taskId);
        if (count == 0) {
            throw ApiException.validationError("调查范围须与至少一景已上传影像有面积交集", null);
        }
    }

    public Quality check(UUID taskId, int version, int revision) {
        return jdbc.queryForObject("""
                WITH scope AS (
                    SELECT geometry AS geom FROM task_survey_areas WHERE task_id = ? AND revision = ?
                ), features AS NOT MATERIALIZED (
                    SELECT feature_id, geometry AS geom FROM polygons
                    WHERE task_id = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?)
                ), mosaic AS (
                    SELECT COALESCE(ST_Union(geom), ST_GeomFromText('MULTIPOLYGON EMPTY',4326)) AS geom
                    FROM features
                ), pairs AS (
                    SELECT ST_CollectionExtract(ST_Intersection(a.geom, b.geom), 3) AS geom
                    FROM features a JOIN features b ON a.feature_id < b.feature_id AND a.geom && b.geom
                    CROSS JOIN scope s
                    WHERE a.geom && s.geom AND b.geom && s.geom AND ST_Relate(a.geom, b.geom, '2********')
                ), duplicate AS (
                    SELECT COALESCE(ST_Union(geom), ST_GeomFromText('MULTIPOLYGON EMPTY',4326)) AS geom FROM pairs
                ), regions AS (
                    SELECT s.geom AS boundary, ST_CollectionExtract(ST_Intersection(s.geom,m.geom),3) AS covered,
                           ST_CollectionExtract(ST_Difference(s.geom,m.geom),3) AS gaps,
                           ST_CollectionExtract(ST_Intersection(s.geom,d.geom),3) AS overlap_geom,
                           ST_CollectionExtract(ST_Difference(m.geom,s.geom),3) AS outside
                    FROM scope s CROSS JOIN mosaic m CROSS JOIN duplicate d
                )
                SELECT fn_survey_area_m2(boundary), fn_survey_area_m2(covered), fn_survey_area_m2(gaps),
                       fn_survey_area_m2(overlap_geom), fn_survey_area_m2(outside),
                       CASE WHEN NOT ST_IsEmpty(gaps) THEN ST_AsGeoJSON(gaps,9) END,
                       CASE WHEN NOT ST_IsEmpty(overlap_geom) THEN ST_AsGeoJSON(overlap_geom,9) END,
                       CASE WHEN NOT ST_IsEmpty(outside) THEN ST_AsGeoJSON(outside,9) END FROM regions
                """, (rs, i) -> new Quality(version, revision, rs.getDouble(1), rs.getDouble(2),
                rs.getDouble(3), rs.getDouble(4), rs.getDouble(5), geometry(rs.getString(6)),
                geometry(rs.getString(7)), geometry(rs.getString(8))), taskId, revision, taskId, version, version);
    }

    private JsonNode geometry(String value) throws SQLException {
        if (value == null) return null;
        try {
            return json.readTree(value);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new SQLException("无法解码调查范围几何", e);
        }
    }
}
