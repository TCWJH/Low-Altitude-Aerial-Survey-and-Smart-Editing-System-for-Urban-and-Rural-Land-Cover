package com.lailcs.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public class FieldCheckRepository {
    public record Check(UUID id, UUID taskId, int taskVersion, List<Double> point, String title, String category,
                        String priority, String detail, String status, String conclusion,
                        int revision, OffsetDateTime updatedAt, String updatedBy, String taskName,
                        UUID assigneeId, String assigneeName, LocalDate dueDate, boolean overdue) {}
    public record Event(int revision, String status, String conclusion, String changedBy,
                        OffsetDateTime changedAt, UUID assigneeId, String assigneeName, LocalDate dueDate) {}

    private static final String SELECT = """
            SELECT f.*, ST_X(f.point) AS lng, ST_Y(f.point) AS lat, u.username AS updated_name,
                   t.name AS task_name, COALESCE(a.display_name, a.username) AS assignee_name,
                   COALESCE(f.status = 'pending'
                            AND f.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date, false) AS overdue
            FROM field_checks f
            JOIN tasks t ON t.id = f.task_id
            LEFT JOIN users u ON u.id = f.updated_by
            LEFT JOIN users a ON a.id = f.assignee_id
            """;
    private static final String WORK_ORDER = """
            ORDER BY (f.status = 'pending') DESC, overdue DESC, (f.priority = 'high') DESC,
                     f.due_date NULLS LAST, f.updated_at DESC, f.id
            """;
    private static final RowMapper<Check> ROW = (rs, n) -> new Check(
            rs.getObject("id", UUID.class), rs.getObject("task_id", UUID.class), rs.getInt("task_version"),
            List.of(rs.getDouble("lng"), rs.getDouble("lat")), rs.getString("title"), rs.getString("category"),
            rs.getString("priority"), rs.getString("detail"), rs.getString("status"), rs.getString("conclusion"),
            rs.getInt("revision"), rs.getObject("updated_at", OffsetDateTime.class), rs.getString("updated_name"),
            rs.getString("task_name"), rs.getObject("assignee_id", UUID.class), rs.getString("assignee_name"),
            rs.getObject("due_date", LocalDate.class), rs.getBoolean("overdue"));
    private final JdbcTemplate jdbc;

    public FieldCheckRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<Check> list(UUID task) {
        return jdbc.query(SELECT + " WHERE f.task_id = ? " + WORK_ORDER, ROW, task);
    }

    public List<Check> assignedTo(UUID user) {
        return jdbc.query(SELECT + " WHERE f.assignee_id = ? " + WORK_ORDER, ROW, user);
    }

    public Optional<Check> find(UUID task, UUID id) {
        return jdbc.query(SELECT + " WHERE f.task_id = ? AND f.id = ?", ROW, task, id).stream().findFirst();
    }

    public Optional<Check> findCandidate(UUID task, int version, String title, double lng, double lat) {
        return jdbc.query(SELECT + """
                WHERE f.task_id = ? AND f.task_version = ? AND f.category = 'land_change' AND f.title = ?
                  AND ST_Equals(f.point, ST_SetSRID(ST_MakePoint(?, ?), 4326))
                LIMIT 1
                """, ROW, task, version, title, lng, lat).stream().findFirst();
    }

    public int insert(UUID id, UUID task, int version, double lng, double lat, String title, String category,
                      String priority, String detail, UUID user, UUID assignee, LocalDate dueDate) {
        return jdbc.update("""
                WITH anchor AS (SELECT ST_SetSRID(ST_MakePoint(?, ?), 4326) AS point)
                INSERT INTO field_checks (id, task_id, task_version, point, title, category, priority, detail,
                                          updated_by, assignee_id, due_date)
                SELECT ?, ?, ?, a.point, ?, ?, ?, ?, ?, ?, ? FROM anchor a
                WHERE EXISTS (SELECT 1 FROM images i WHERE i.task_id = ? AND ST_Covers(i.bbox, a.point))
                """, lng, lat, id, task, version, title, category, priority, detail, user, assignee, dueDate, task);
    }

    public int update(UUID id, UUID task, int base, String status, String conclusion, UUID user) {
        return jdbc.update("""
                UPDATE field_checks SET revision = revision + 1, status = ?, conclusion = ?,
                    updated_by = ?, updated_at = now()
                WHERE id = ? AND task_id = ? AND revision = ?
                """, status, conclusion, user, id, task, base);
    }

    public int setDispatch(UUID id, UUID task, int base, UUID assignee, LocalDate dueDate, UUID user) {
        return jdbc.update("""
                UPDATE field_checks SET revision = revision + 1, assignee_id = ?, due_date = ?,
                    updated_by = ?, updated_at = now()
                WHERE id = ? AND task_id = ? AND revision = ?
                """, assignee, dueDate, user, id, task, base);
    }

    public void record(UUID id, UUID user) {
        jdbc.update("""
                INSERT INTO field_check_events(check_id, revision, status, conclusion, changed_by, assignee_id, due_date)
                SELECT id, revision, status, conclusion, ?, assignee_id, due_date FROM field_checks WHERE id = ?
                """, user, id);
    }

    public List<Event> history(UUID id) {
        return jdbc.query("""
                SELECT e.revision, e.status, e.conclusion, u.username, e.changed_at,
                       e.assignee_id, COALESCE(a.display_name, a.username) AS assignee_name, e.due_date
                FROM field_check_events e LEFT JOIN users u ON e.changed_by = u.id
                LEFT JOIN users a ON a.id = e.assignee_id
                WHERE e.check_id = ? ORDER BY e.revision DESC
                """, (rs, n) -> new Event(rs.getInt(1), rs.getString(2), rs.getString(3), rs.getString(4),
                rs.getObject(5, OffsetDateTime.class), rs.getObject(6, UUID.class), rs.getString(7),
                rs.getObject(8, LocalDate.class)), id);
    }
}
