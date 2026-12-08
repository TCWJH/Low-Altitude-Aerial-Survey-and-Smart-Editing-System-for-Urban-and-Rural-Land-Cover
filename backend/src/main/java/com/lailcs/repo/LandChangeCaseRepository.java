package com.lailcs.repo;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import com.lailcs.dto.AuthDtos.PageResult;
import com.lailcs.security.AuthPrincipal;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.UUID;

@Repository
public class LandChangeCaseRepository {
    public record Summary(UUID id, String title, UUID baselineTaskId, String baselineTaskName,
                          UUID comparisonTaskId, String comparisonTaskName,
                          int baselineVersion, int comparisonVersion, int baselineScopeRevision,
                          int comparisonScopeRevision, double minAreaM2, double changedAreaM2,
                          OffsetDateTime createdAt, String createdBy) {}
    public record Detail(Summary summary, JsonNode result) {}

    private static final String FIELDS = """
            SELECT c.id, c.title, c.baseline_task_id, b.name AS baseline_task_name,
                   c.comparison_task_id, p.name AS comparison_task_name, c.baseline_version,
                   c.comparison_version, c.baseline_scope_revision, c.comparison_scope_revision,
                   c.min_area_m2, (c.snapshot->>'changed_area_m2')::double precision AS changed_area_m2,
                   c.created_at, u.username AS created_by
            """;
    private static final String VISIBLE = """
            FROM land_change_cases c
            JOIN tasks b ON b.id = c.baseline_task_id
            JOIN tasks p ON p.id = c.comparison_task_id
            LEFT JOIN users u ON u.id = c.created_by
            WHERE (? OR ((b.owner_id = ? OR b.assignee = ?) AND (p.owner_id = ? OR p.assignee = ?)))
            """;
    private static final RowMapper<Summary> SUMMARY = (rs, i) -> new Summary(
            rs.getObject("id", UUID.class), rs.getString("title"),
            rs.getObject("baseline_task_id", UUID.class), rs.getString("baseline_task_name"),
            rs.getObject("comparison_task_id", UUID.class), rs.getString("comparison_task_name"),
            rs.getInt("baseline_version"), rs.getInt("comparison_version"),
            rs.getInt("baseline_scope_revision"), rs.getInt("comparison_scope_revision"),
            rs.getDouble("min_area_m2"), rs.getDouble("changed_area_m2"),
            rs.getObject("created_at", OffsetDateTime.class), rs.getString("created_by"));

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public LandChangeCaseRepository(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public void insert(UUID id, String title, UUID baseline, UUID comparison,
                       JsonNode snapshot, UUID creator) {
        jdbc.update("""
                INSERT INTO land_change_cases (id, title, baseline_task_id, comparison_task_id,
                    baseline_version, comparison_version, baseline_scope_revision, comparison_scope_revision,
                    min_area_m2, snapshot, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?)
                """, id, title, baseline, comparison, snapshot.path("baseline_version").asInt(),
                snapshot.path("comparison_version").asInt(), snapshot.path("baseline_scope_revision").asInt(),
                snapshot.path("comparison_scope_revision").asInt(), snapshot.path("min_area_m2").asDouble(),
                snapshot.toString(), creator);
    }

    public PageResult<Summary> list(AuthPrincipal principal, int page, int pageSize) {
        // Like TaskService.getForView, surveyors need ownership or assignment on each source.
        var count = jdbc.queryForObject("SELECT count(*) " + VISIBLE, Long.class,
                principal.canSeeAllTasks(), principal.id(), principal.username(), principal.id(), principal.username());
        var items = jdbc.query(FIELDS + VISIBLE + " ORDER BY c.created_at DESC, c.id LIMIT ? OFFSET ?", SUMMARY,
                principal.canSeeAllTasks(), principal.id(), principal.username(), principal.id(),
                principal.username(), pageSize, (page - 1L) * pageSize);
        return new PageResult<>(items, count == null ? 0 : count, page, pageSize);
    }

    public Detail get(AuthPrincipal principal, UUID id) {
        return jdbc.query(FIELDS + ", c.snapshot::text AS result " + VISIBLE + " AND c.id = ?",
                (rs, i) -> new Detail(SUMMARY.mapRow(rs, i), read(rs.getString("result"))),
                principal.canSeeAllTasks(), principal.id(), principal.username(),
                principal.id(), principal.username(), id).stream().findFirst()
                .orElseThrow(() -> ApiException.notFound("监测记录"));
    }

    private JsonNode read(String snapshot) {
        try {
            return json.readTree(snapshot);
        } catch (JsonProcessingException e) {
            throw ApiException.internalError();
        }
    }
}
