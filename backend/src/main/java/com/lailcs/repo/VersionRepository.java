package com.lailcs.repo;

import com.lailcs.domain.Rows.ReviewRow;
import com.lailcs.domain.Rows.VersionRow;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * versions / reviews 表访问。
 *
 * <p>为什么版本列表要 UNION reviews：提交审核与审核结论**不改版本号**，而 versions 上有
 * UNIQUE(task_id, version)，同一版本不可能插第二行审计记录，所以只能落在 reviews 表，
 * 查列表时合并成一条时间线（契约 §4.5 的 Version 语义）。
 */
@Repository
public class VersionRepository {

    private static final RowMapper<VersionRow> VERSION_MAP = (rs, i) -> new VersionRow(
            rs.getInt("version"),
            rs.getString("change_type"),
            rs.getString("change_log"),
            rs.getObject("changed_at", java.time.OffsetDateTime.class),
            rs.getInt("polygon_count"),
            readUuidArray(rs.getArray("affected_ids")),
            rs.getObject("user_id", UUID.class),
            rs.getString("username"));

    private static final RowMapper<ReviewRow> REVIEW_MAP = (rs, i) -> new ReviewRow(
            rs.getInt("version"),
            rs.getString("action"),
            rs.getString("comment"),
            rs.getObject("created_at", java.time.OffsetDateTime.class),
            rs.getObject("user_id", UUID.class),
            rs.getString("username"));

    private final JdbcTemplate jdbc;

    public VersionRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<VersionRow> listTimeline(UUID taskId) {
        return jdbc.query("""
                SELECT * FROM (
                    SELECT v.version, v.change_type, v.change_log, v.changed_at, v.polygon_count,
                           v.affected_ids, v.changed_by AS user_id, u.username
                    FROM versions v
                    LEFT JOIN users u ON u.id = v.changed_by
                    WHERE v.task_id = ?::uuid
                    UNION ALL
                    SELECT r.version, r.action AS change_type, r.comment AS change_log, r.created_at AS changed_at,
                           0 AS polygon_count, '{}'::uuid[] AS affected_ids,
                           r.reviewer_id AS user_id, u2.username
                    FROM reviews r
                    LEFT JOIN users u2 ON u2.id = r.reviewer_id
                    WHERE r.task_id = ?::uuid
                ) t
                ORDER BY t.version DESC, t.changed_at DESC
                """, VERSION_MAP, taskId.toString(), taskId.toString());
    }

    public void insertReview(UUID taskId, int version, String action, String comment, UUID reviewerId) {
        jdbc.update("""
                INSERT INTO reviews (task_id, version, action, comment, reviewer_id)
                VALUES (?, ?, ?, ?, ?)
                """, taskId, version, action, comment, reviewerId);
    }

    /** 任务卡片上的 last_review：取最近一条审核记录。 */
    public Optional<ReviewRow> lastReview(UUID taskId) {
        return jdbc.query("""
                SELECT r.version, r.action, r.comment, r.created_at, r.reviewer_id AS user_id, u.username
                FROM reviews r
                LEFT JOIN users u ON u.id = r.reviewer_id
                WHERE r.task_id = ?
                ORDER BY r.created_at DESC
                LIMIT 1
                """, REVIEW_MAP, taskId).stream().findFirst();
    }

    private static List<UUID> readUuidArray(java.sql.Array arr) {
        if (arr == null) {
            return List.of();
        }
        try {
            Object[] raw = (Object[]) arr.getArray();
            List<UUID> out = new ArrayList<>(raw.length);
            for (Object o : raw) {
                out.add(o instanceof UUID u ? u : UUID.fromString(String.valueOf(o)));
            }
            return out;
        } catch (java.sql.SQLException e) {
            throw new IllegalStateException("读取 uuid[] 失败", e);
        }
    }
}
