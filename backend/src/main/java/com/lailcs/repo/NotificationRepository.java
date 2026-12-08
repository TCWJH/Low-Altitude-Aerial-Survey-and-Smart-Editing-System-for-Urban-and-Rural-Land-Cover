package com.lailcs.repo;

import com.lailcs.domain.Rows.NotificationRow;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/** notifications 表访问。 */
@Repository
public class NotificationRepository {

    private static final RowMapper<NotificationRow> MAP = (rs, i) -> new NotificationRow(
            rs.getObject("id", UUID.class),
            rs.getObject("user_id", UUID.class),
            rs.getObject("task_id", UUID.class),
            rs.getString("type"),
            rs.getString("message"),
            rs.getBoolean("is_read"),
            rs.getObject("created_at", OffsetDateTime.class));

    private final JdbcTemplate jdbc;

    public NotificationRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID userId, UUID taskId, String type, String message) {
        jdbc.update("INSERT INTO notifications (user_id, task_id, type, message) VALUES (?, ?, ?, ?)",
                userId, taskId, type, message);
    }

    public List<NotificationRow> recent(UUID userId, int limit) {
        return jdbc.query("SELECT * FROM notifications WHERE user_id = ? "
                        + "ORDER BY created_at DESC, id DESC LIMIT ?",
                MAP, userId, limit);
    }

    public List<NotificationRow> recentUnread(UUID userId, int limit) {
        return jdbc.query("SELECT * FROM notifications WHERE user_id = ? AND NOT is_read "
                        + "ORDER BY created_at DESC, id DESC LIMIT ?",
                MAP, userId, limit);
    }

    public long unreadCount(UUID userId) {
        Long n = jdbc.queryForObject("SELECT count(*) FROM notifications WHERE user_id = ? AND NOT is_read",
                Long.class, userId);
        return n == null ? 0 : n;
    }

    /** 只改自己的通知，返回受影响行数。 */
    public int markRead(UUID id, UUID userId) {
        return jdbc.update("UPDATE notifications SET is_read = true WHERE id = ? AND user_id = ?", id, userId);
    }

    public int markAllRead(UUID userId) {
        return jdbc.update("UPDATE notifications SET is_read = true WHERE user_id = ? AND NOT is_read", userId);
    }
}
