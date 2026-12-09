package com.lailcs.web;

import com.lailcs.common.ApiException;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/field-dispatch")
public class FieldDispatchBoardController {
    private final JdbcTemplate jdbc;

    public FieldDispatchBoardController(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record Slot(UUID id, UUID taskId, String taskName, String title, String category, String priority,
                       String status, int revision, UUID assigneeId, String assigneeName, LocalDate dueDate,
                       boolean overdue, boolean taskAccess) {}

    public record Board(LocalDate today, LocalDate weekStart, LocalDate weekEnd, List<Slot> items) {}

    @GetMapping("/board")
    public Board board(@CurrentUser AuthPrincipal principal,
                       @RequestParam(name = "week_start", required = false)
                       @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate requestedWeek) {
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
        LocalDate anchor = requestedWeek == null ? today : requestedWeek;
        if (anchor.getYear() < 1 || anchor.isAfter(LocalDate.of(9999, 12, 26))) {
            throw ApiException.validationError("所选排期超出支持范围", null);
        }
        LocalDate monday = anchor.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        LocalDate sunday = monday.plusDays(6);
        // Reuse the owner and task-assignee scope used by TaskService; direct field assignees can see their checkpoint only.
        var items = jdbc.query("""
                WITH visible AS (
                    SELECT f.*, t.name AS task_name, COALESCE(a.display_name, a.username) AS assignee_name,
                           COALESCE(f.status = 'pending' AND f.due_date < ?, false) AS overdue,
                           (? OR t.owner_id = ? OR COALESCE(t.assignee = ?, false)) AS task_access
                    FROM field_checks f
                    JOIN tasks t ON t.id = f.task_id
                    LEFT JOIN users a ON a.id = f.assignee_id
                    WHERE f.due_date BETWEEN ? AND ?
          AND t.deleted_at IS NULL
                        OR (f.status = 'pending' AND (f.due_date < ? OR f.due_date IS NULL))
                )
                SELECT id, task_id, task_name, title, category, priority, status, revision,
                       assignee_id, assignee_name, due_date, overdue, task_access
                FROM visible
                WHERE task_access OR assignee_id = ?
                ORDER BY (status = 'pending') DESC, (priority = 'high') DESC,
                         due_date NULLS LAST, updated_at DESC, id
                """, (rs, n) -> new Slot(
                rs.getObject("id", UUID.class), rs.getObject("task_id", UUID.class), rs.getString("task_name"),
                rs.getString("title"), rs.getString("category"), rs.getString("priority"), rs.getString("status"),
                rs.getInt("revision"), rs.getObject("assignee_id", UUID.class), rs.getString("assignee_name"),
                rs.getObject("due_date", LocalDate.class), rs.getBoolean("overdue"), rs.getBoolean("task_access")),
                today, principal.canSeeAllTasks(), principal.id(), principal.username(), monday, sunday, today,
                principal.id());
        return new Board(today, monday, sunday, items);
    }
}
