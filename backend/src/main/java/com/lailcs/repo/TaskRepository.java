package com.lailcs.repo;

import com.lailcs.domain.Rows.TaskRow;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** tasks 表访问（含空间列拆分成 4 个 double）。 */
@Repository
public class TaskRepository {

    private static final String COLS = """
            id, name, description, assignee, deadline, status, owner_id, current_version,
            ST_XMin(bbox) AS min_lon, ST_YMin(bbox) AS min_lat,
            ST_XMax(bbox) AS max_lon, ST_YMax(bbox) AS max_lat,
            created_at, updated_at
            """;

    private static final RowMapper<TaskRow> MAP = (rs, i) -> new TaskRow(
            rs.getObject("id", UUID.class),
            rs.getString("name"),
            rs.getString("description"),
            rs.getString("assignee"),
            rs.getObject("deadline", LocalDate.class),
            rs.getString("status"),
            rs.getObject("owner_id", UUID.class),
            rs.getInt("current_version"),
            (Double) rs.getObject("min_lon"),
            (Double) rs.getObject("min_lat"),
            (Double) rs.getObject("max_lon"),
            (Double) rs.getObject("max_lat"),
            rs.getObject("created_at", java.time.OffsetDateTime.class),
            rs.getObject("updated_at", java.time.OffsetDateTime.class));

    private final JdbcTemplate jdbc;

    public TaskRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID id, String name, String description, String assignee, LocalDate deadline, UUID ownerId) {
        jdbc.update("""
                        INSERT INTO tasks (id, name, description, assignee, deadline, owner_id)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                id, name, description, assignee, deadline, ownerId);
    }

    public Optional<TaskRow> findById(UUID id) {
        return jdbc.query("SELECT " + COLS + " FROM tasks WHERE id = ?", MAP, id).stream().findFirst();
    }

    /** 写操作前锁行：并发提交同一任务时按行串行，避免版本号错乱。 */
    public Optional<TaskRow> findByIdForUpdate(UUID id) {
        return jdbc.query("SELECT " + COLS + " FROM tasks WHERE id = ? FOR UPDATE", MAP, id)
                .stream().findFirst();
    }

    /** 列表过滤：ownerId / statuses / keyword / assignee 都可空；sort 只有 created_at_desc 与 deadline_asc。 */
    public List<TaskRow> list(UUID ownerId, List<String> statuses, String keyword, String assignee,
                              String sort, int offset, int limit) {
        List<Object> args = new ArrayList<>();
        String where = buildWhere(ownerId, statuses, keyword, assignee, args);
        String order = "deadline_asc".equals(sort)
                ? "ORDER BY deadline ASC NULLS LAST, created_at DESC"
                : "ORDER BY created_at DESC";
        args.add(limit);
        args.add(offset);
        return jdbc.query("SELECT " + COLS + " FROM tasks " + where + " " + order + " LIMIT ? OFFSET ?",
                MAP, args.toArray());
    }

    public long count(UUID ownerId, List<String> statuses, String keyword, String assignee) {
        List<Object> args = new ArrayList<>();
        String where = buildWhere(ownerId, statuses, keyword, assignee, args);
        Long n = jdbc.queryForObject("SELECT count(*) FROM tasks " + where, Long.class, args.toArray());
        return n == null ? 0 : n;
    }

    private String buildWhere(UUID ownerId, List<String> statuses, String keyword, String assignee,
                              List<Object> args) {
        StringBuilder sb = new StringBuilder("WHERE 1 = 1");
        if (ownerId != null) {
            sb.append(" AND owner_id = ?::uuid");
            args.add(ownerId.toString());
        }
        if (statuses != null && !statuses.isEmpty()) {
            sb.append(" AND status = ANY(?::text[])");
            args.add("{" + String.join(",", statuses) + "}");
        }
        if (keyword != null && !keyword.isBlank()) {
            sb.append(" AND (name ILIKE ? OR description ILIKE ? OR assignee ILIKE ?)");
            String pattern = "%" + keyword.trim() + "%";
            args.addAll(List.of(pattern, pattern, pattern));
        }
        if (assignee != null) {
            sb.append(" AND assignee = ?");
            args.add(assignee);
        }
        return sb.toString();
    }

    /** 只更新传入的列（列名由 service 用白名单给出，不接受外部输入）。 */
    public void updateFields(UUID id, Map<String, Object> fields) {
        if (fields.isEmpty()) {
            return;
        }
        Map<String, Object> ordered = new LinkedHashMap<>(fields);
        List<Object> args = new ArrayList<>();
        StringBuilder sb = new StringBuilder("UPDATE tasks SET ");
        boolean first = true;
        for (Map.Entry<String, Object> e : ordered.entrySet()) {
            if (!first) {
                sb.append(", ");
            }
            sb.append(e.getKey()).append(" = ?");
            args.add(e.getValue());
            first = false;
        }
        sb.append(", updated_at = now() WHERE id = ?::uuid");
        args.add(id.toString());
        jdbc.update(sb.toString(), args.toArray());
    }

    public void updateStatus(UUID id, String status) {
        jdbc.update("UPDATE tasks SET status = ?, updated_at = now() WHERE id = ?", status, id);
    }

    /** 上传后重算任务外包框（影像 bbox 的并集外接矩形）；没有影像则清空。 */
    public void refreshBbox(UUID id) {
        jdbc.update("""
                UPDATE tasks SET bbox = (
                    SELECT ST_Envelope(ST_Collect(bbox)) FROM images WHERE task_id = ?::uuid
                ), updated_at = now()
                WHERE id = ?::uuid
                """, id.toString(), id.toString());
    }

    public void clearBbox(UUID id) {
        jdbc.update("UPDATE tasks SET bbox = NULL, updated_at = now() WHERE id = ?", id);
    }

    public void delete(UUID id) {
        jdbc.update("DELETE FROM tasks WHERE id = ?", id);
    }

    public long countImages(UUID taskId) {
        Long n = jdbc.queryForObject("SELECT count(*) FROM images WHERE task_id = ?", Long.class, taskId);
        return n == null ? 0 : n;
    }
}
