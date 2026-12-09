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
            id, name, description, assignee, assignee_id, deadline, status, owner_id, current_version,
            ST_XMin(bbox) AS min_lon, ST_YMin(bbox) AS min_lat,
            ST_XMax(bbox) AS max_lon, ST_YMax(bbox) AS max_lat,
            deleted_at, delete_reason, deleted_by, archived_at, created_at, updated_at
            """;

    private static final RowMapper<TaskRow> MAP = (rs, i) -> new TaskRow(
            rs.getObject("id", UUID.class),
            rs.getString("name"),
            rs.getString("description"),
            rs.getString("assignee"),
            rs.getObject("assignee_id", UUID.class),
            rs.getObject("deadline", LocalDate.class),
            rs.getString("status"),
            rs.getObject("owner_id", UUID.class),
            rs.getInt("current_version"),
            (Double) rs.getObject("min_lon"),
            (Double) rs.getObject("min_lat"),
            (Double) rs.getObject("max_lon"),
            (Double) rs.getObject("max_lat"),
            rs.getObject("deleted_at", java.time.OffsetDateTime.class),
            rs.getString("delete_reason"),
            rs.getObject("deleted_by", UUID.class),
            rs.getObject("archived_at", java.time.OffsetDateTime.class),
            rs.getObject("created_at", java.time.OffsetDateTime.class),
            rs.getObject("updated_at", java.time.OffsetDateTime.class));

    private final JdbcTemplate jdbc;

    public TaskRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID id, String name, String description, String assignee, UUID assigneeId,
                       LocalDate deadline, UUID ownerId) {
        jdbc.update("""
                        INSERT INTO tasks (id, name, description, assignee, assignee_id, deadline, owner_id)
                        VALUES (?, ?, ?, ?, ?::uuid, ?, ?)
                        """,
                id, name, description, assignee,
                assigneeId == null ? null : assigneeId.toString(),
                deadline, ownerId);
    }

    public Optional<TaskRow> findById(UUID id) {
        return jdbc.query("SELECT " + COLS + " FROM tasks WHERE id = ?", MAP, id).stream().findFirst();
    }

    /** 写操作前锁行：并发提交同一任务时按行串行，避免版本号错乱。 */
    public Optional<TaskRow> findByIdForUpdate(UUID id) {
        return jdbc.query("SELECT " + COLS + " FROM tasks WHERE id = ? FOR UPDATE", MAP, id)
                .stream().findFirst();
    }

    /**
     * 列表过滤：ownerId / statuses / keyword / assignee 都可空；sort 只有 created_at_desc 与 deadline_asc。
     * {@code scope} 决定看哪一堆任务：{@code active}（默认，排除回收站与归档）、
     * {@code trash}（只看回收站）、{@code all}（含回收站，管理端审计用）。
     */
    public List<TaskRow> list(UUID ownerId, List<String> statuses, String keyword, String assignee,
                              String sort, String scope, int offset, int limit) {
        List<Object> args = new ArrayList<>();
        String where = buildWhere(ownerId, statuses, keyword, assignee, scope, args);
        String order = "deadline_asc".equals(sort)
                ? "ORDER BY deadline ASC NULLS LAST, created_at DESC"
                : "ORDER BY created_at DESC";
        args.add(limit);
        args.add(offset);
        return jdbc.query("SELECT " + COLS + " FROM tasks " + where + " " + order + " LIMIT ? OFFSET ?",
                MAP, args.toArray());
    }

    public long count(UUID ownerId, List<String> statuses, String keyword, String assignee, String scope) {
        List<Object> args = new ArrayList<>();
        String where = buildWhere(ownerId, statuses, keyword, assignee, scope, args);
        Long n = jdbc.queryForObject("SELECT count(*) FROM tasks " + where, Long.class, args.toArray());
        return n == null ? 0 : n;
    }

    private String buildWhere(UUID ownerId, List<String> statuses, String keyword, String assignee,
                              String scope, List<Object> args) {
        StringBuilder sb = new StringBuilder("WHERE 1 = 1");
        // 回收站与正常列表是互斥视图：默认列表永远看不到已删除的，回收站只看到已删除的
        if ("trash".equals(scope)) {
            sb.append(" AND deleted_at IS NOT NULL");
        } else if (!"all".equals(scope)) {
            sb.append(" AND deleted_at IS NULL");
        }
        if (ownerId != null) {
            sb.append(" AND owner_id = ?::uuid");
            args.add(ownerId.toString());
        }
        if (statuses != null && !statuses.isEmpty()) {
            // 逐个占位，不再把状态拼进 "{a,b}" 字面量：状态里带逗号/花括号时
            // 旧写法会让 PostgreSQL 在解析数组时报错，变成 500。
            sb.append(" AND status IN (").append(String.join(",", statuses.stream().map(s -> "?").toList())).append(")");
            args.addAll(statuses);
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
            // assignee_id 是 uuid 列：Service 传的是字符串，必须显式 cast，
            // 否则 PostgreSQL 会报 "column is of type uuid but expression is of type character varying"
            sb.append(e.getKey()).append(" = ?").append("assignee_id".equals(e.getKey()) ? "::uuid" : "");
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

    /**
     * 软删除：只是打上删除标记，行还在（多边形/版本/影像全都留着），可恢复。
     * 真正把任务从库里抹掉的是 {@link #purge(UUID)}，只给"回收站超过保留期"的清理任务用。
     */
    public void softDelete(UUID id, UUID actorId, String reason) {
        jdbc.update("""
                UPDATE tasks SET deleted_at = now(), deleted_by = ?, delete_reason = ?, updated_at = now()
                WHERE id = ?::uuid
                """, actorId, reason, id.toString());
    }

    public void restore(UUID id) {
        jdbc.update("""
                UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL, updated_at = now()
                WHERE id = ?::uuid
                """, id.toString());
    }

    /** 归档：审核通过的成果冻结起来，不再出现在默认列表，但数据完整可查。 */
    public void archive(UUID id, UUID actorId) {
        jdbc.update("""
                UPDATE tasks SET archived_at = now(), archived_by = ?, updated_at = now()
                WHERE id = ?::uuid
                """, actorId, id.toString());
    }

    public void unarchive(UUID id) {
        jdbc.update("UPDATE tasks SET archived_at = NULL, archived_by = NULL, updated_at = now() WHERE id = ?::uuid",
                id.toString());
    }

    /** 物理删除（回收站的最终结局，或从未上传过东西的空任务）。 */
    public void purge(UUID id) {
        jdbc.update("DELETE FROM tasks WHERE id = ?::uuid", id.toString());
    }

    /** 回收站里超过保留期的任务（默认 30 天），交给定时清理任务。 */
    public List<TaskRow> expiredTrash(long retentionDays, int limit) {
        return jdbc.query("SELECT " + COLS + " FROM tasks WHERE deleted_at IS NOT NULL "
                        + "AND deleted_at < now() - (? || ' days')::interval ORDER BY deleted_at LIMIT ?",
                MAP, (int) retentionDays, limit);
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

    public long countImages(UUID taskId) {
        Long n = jdbc.queryForObject("SELECT count(*) FROM images WHERE task_id = ?", Long.class, taskId);
        return n == null ? 0 : n;
    }
}
