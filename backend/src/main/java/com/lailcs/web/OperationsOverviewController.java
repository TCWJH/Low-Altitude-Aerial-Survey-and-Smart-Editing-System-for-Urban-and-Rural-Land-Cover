package com.lailcs.web;

import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/operations")
public class OperationsOverviewController {
    private final JdbcTemplate jdbc;

    public OperationsOverviewController(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public enum Queue {
        ACTIVE, OVERDUE, REVIEW, FIELD, ARCHIVED
    }

    public record WorkRow(UUID taskId, String taskName, String status, int version, String assignee,
                          LocalDate deadline, boolean overdue, boolean awaitingReview, int blockingIssues,
                          int pendingChecks, int priorityChecks, int overdueChecks, String lastReview) {
        boolean matches(Queue queue) {
            return switch (queue) {
                case ACTIVE -> !"done".equals(status) || pendingChecks > 0;
                case OVERDUE -> overdue || overdueChecks > 0;
                case REVIEW -> awaitingReview || blockingIssues > 0 || "reject".equals(lastReview) && !"done".equals(status);
                case FIELD -> pendingChecks > 0;
                case ARCHIVED -> "done".equals(status);
            };
        }
    }

    public record Overview(LocalDate asOf, Map<Queue, Integer> counts, List<WorkRow> tasks) {}

    @GetMapping("/overview")
    public Overview overview(@CurrentUser AuthPrincipal principal) {
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
        var ordered = jdbc.query("""
                WITH work AS (
                    SELECT t.id, t.name, t.status, t.current_version, t.assignee, t.deadline, t.updated_at,
                           (t.status <> 'done' AND COALESCE(t.deadline < ?, false)) AS overdue,
                           COALESCE(t.status = 'reviewing' AND r.action = 'submit', false) AS awaiting_review,
                           r.action AS last_review,
                           issues.blocking_issues, field.pending_checks, field.priority_checks, field.overdue_checks
                    FROM tasks t
                    LEFT JOIN LATERAL (
                        SELECT action FROM reviews WHERE task_id = t.id ORDER BY created_at DESC LIMIT 1
                    ) r ON true
                    LEFT JOIN LATERAL (
                        SELECT count(*) AS blocking_issues FROM review_issues
                        WHERE task_id = t.id AND blocking AND status IN ('open', 'fixed')
                    ) issues ON true
                    LEFT JOIN LATERAL (
                        SELECT count(*) AS pending_checks, count(*) FILTER (WHERE priority = 'high') AS priority_checks,
                               count(*) FILTER (WHERE due_date < ?) AS overdue_checks
                        FROM field_checks WHERE task_id = t.id AND status = 'pending'
                    ) field ON true
                    WHERE t.deleted_at IS NULL
                      AND (? OR t.owner_id = ? OR t.assignee = ?)
                )
                SELECT * FROM work
                ORDER BY overdue DESC, overdue_checks DESC, (blocking_issues > 0) DESC, awaiting_review DESC,
                         priority_checks DESC, pending_checks DESC,
                         (status <> 'done') DESC, deadline ASC NULLS LAST, updated_at DESC, id
                """, (rs, n) -> new WorkRow(rs.getObject("id", UUID.class), rs.getString("name"),
                rs.getString("status"), rs.getInt("current_version"), rs.getString("assignee"),
                rs.getObject("deadline", LocalDate.class), rs.getBoolean("overdue"),
                rs.getBoolean("awaiting_review"), rs.getInt("blocking_issues"),
                rs.getInt("pending_checks"), rs.getInt("priority_checks"), rs.getInt("overdue_checks"),
                rs.getString("last_review")),
                today, today, principal.canSeeAllTasks(), principal.id(), principal.username());
        var counts = new EnumMap<Queue, Integer>(Queue.class);
        for (Queue queue : Queue.values()) {
            counts.put(queue, (int) ordered.stream().filter(row -> row.matches(queue)).count());
        }
        return new Overview(today, counts, ordered);
    }
}
