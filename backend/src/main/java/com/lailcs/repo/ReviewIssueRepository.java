package com.lailcs.repo;

import com.lailcs.domain.Rows.ReviewIssueRow;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** review_issues 表访问。 */
@Repository
public class ReviewIssueRepository {

    private static final String COLS = """
            i.id, i.task_id, i.feature_id, ST_X(i.anchor) AS lng, ST_Y(i.anchor) AS lat,
            i.version, i.category, i.comment, i.status, i.blocking, i.fix_note, i.fixed_version,
            i.raised_by AS raised_by_id, ru.username AS raised_by,
            i.raised_at,
            i.fixed_by AS fixed_by_id, fu.username AS fixed_by,
            i.fixed_at,
            i.resolved_by AS resolved_by_id, su.username AS resolved_by,
            i.resolved_at
            """;

    private static final String FROM = """
            FROM review_issues i
            LEFT JOIN users ru ON ru.id = i.raised_by
            LEFT JOIN users fu ON fu.id = i.fixed_by
            LEFT JOIN users su ON su.id = i.resolved_by
            """;

    private static final RowMapper<ReviewIssueRow> MAP = (rs, i) -> new ReviewIssueRow(
            rs.getObject("id", UUID.class),
            rs.getObject("task_id", UUID.class),
            rs.getObject("feature_id", UUID.class),
            rs.getDouble("lng"),
            rs.getDouble("lat"),
            rs.getInt("version"),
            rs.getString("category"),
            rs.getString("comment"),
            rs.getString("status"),
            rs.getBoolean("blocking"),
            rs.getString("fix_note"),
            rs.getObject("fixed_version", Integer.class),
            rs.getObject("raised_by_id", UUID.class),
            rs.getString("raised_by"),
            rs.getObject("raised_at", OffsetDateTime.class),
            rs.getObject("fixed_by_id", UUID.class),
            rs.getString("fixed_by"),
            rs.getObject("fixed_at", OffsetDateTime.class),
            rs.getObject("resolved_by_id", UUID.class),
            rs.getString("resolved_by"),
            rs.getObject("resolved_at", OffsetDateTime.class));

    private final JdbcTemplate jdbc;

    public ReviewIssueRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID id, UUID taskId, UUID featureId, double lng, double lat, int version,
                       String category, String comment, boolean blocking, UUID raisedBy) {
        jdbc.update("""
                INSERT INTO review_issues
                    (id, task_id, feature_id, anchor, version, category, comment, blocking, raised_by)
                VALUES (?, ?, ?, ST_SetSRID(ST_MakePoint(?, ?), 4326), ?, ?, ?, ?, ?)
                """, id, taskId, featureId, lng, lat, version, category, comment, blocking, raisedBy);
    }

    public Optional<ReviewIssueRow> findById(UUID id) {
        return jdbc.query("SELECT " + COLS + FROM + " WHERE i.id = ?", MAP, id).stream().findFirst();
    }

    /** status 可空：不传返回全部；排序先未解决后已解决，同类按提出时间倒序。 */
    public List<ReviewIssueRow> listByTask(UUID taskId, String status) {
        StringBuilder sql = new StringBuilder("SELECT " + COLS + FROM + " WHERE i.task_id = ?");
        List<Object> args = new java.util.ArrayList<>(List.of(taskId));
        if (status != null && !status.isBlank()) {
            sql.append(" AND i.status = ?");
            args.add(status);
        }
        sql.append("""
                 ORDER BY (i.status IN ('open','fixed')) DESC, i.raised_at DESC, i.id DESC
                """);
        return jdbc.query(sql.toString(), MAP, args.toArray());
    }

    /** 阻断审核通过的问题数：open 或 fixed 且 blocking。 */
    public long countBlockingUnresolved(UUID taskId) {
        Long n = jdbc.queryForObject("""
                SELECT count(*) FROM review_issues
                WHERE task_id = ? AND blocking AND status IN ('open','fixed')
                """, Long.class, taskId);
        return n == null ? 0 : n;
    }

    /** 调查员整改完成：open -> fixed，记录处理说明与当前版本。 */
    public void markFixed(UUID id, String fixNote, int fixedVersion, UUID fixedBy) {
        jdbc.update("""
                UPDATE review_issues
                SET status = 'fixed', fix_note = ?, fixed_version = ?, fixed_by = ?, fixed_at = now()
                WHERE id = ? AND status = 'open'
                """, fixNote, fixedVersion, fixedBy, id);
    }

    /** 审核员确认解决：fixed -> resolved。 */
    public void markResolved(UUID id, UUID resolvedBy) {
        jdbc.update("""
                UPDATE review_issues
                SET status = 'resolved', resolved_by = ?, resolved_at = now()
                WHERE id = ? AND status = 'fixed'
                """, resolvedBy, id);
    }

    /** 审核员退回重改：fixed -> open（保留处理说明供参考）。 */
    public void reopen(UUID id) {
        jdbc.update("""
                UPDATE review_issues SET status = 'open', fixed_at = now()
                WHERE id = ? AND status = 'fixed'
                """, id);
    }

    /** 审核员取消问题（例如确认无需整改）。 */
    public void cancel(UUID id, UUID resolvedBy) {
        jdbc.update("""
                UPDATE review_issues
                SET status = 'cancelled', resolved_by = ?, resolved_at = now()
                WHERE id = ? AND status IN ('open','fixed')
                """, resolvedBy, id);
    }
}
