package com.lailcs.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * audit_logs 表访问（只增不改：审计日志一旦写入就不允许更新或删除）。
 *
 * <p>查询接口只给管理员用，且固定按时间倒序 —— 审计的第一诉求是"能按时间线还原发生了什么"。</p>
 */
@Repository
public class AuditLogRepository {

    /** 一条审计日志（读出来的形状）。 */
    public record AuditRow(long id, OffsetDateTime at, UUID actorId, String actorUsername, String action,
                           String targetType, UUID targetId, Integer status, String ip, String requestId,
                           String detail) {
    }

    private static final String COLS = """
            id, at, actor_id, actor_username, action, target_type, target_id, status, ip, request_id,
            detail::text AS detail
            """;

    private final JdbcTemplate jdbc;

    public AuditLogRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID actorId, String actorUsername, String action, String targetType, UUID targetId,
                       Integer status, String ip, String requestId, String detail) {
        // 用命名参数而不是 "?"：这条 SQL 有 9 个占位符，裸 ? 一旦顺序或个数错位，
        // PostgreSQL 报的是 "未设定参数值 N" 这种完全看不出是哪个字段的错误。
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("actorId", actorId);
        params.put("actorUsername", actorUsername);
        params.put("action", action);
        params.put("targetType", targetType);
        params.put("targetId", targetId);
        params.put("status", status);
        params.put("ip", ip);
        params.put("requestId", requestId);
        params.put("detail", detail);
        new NamedParameterJdbcTemplate(jdbc).update("""
                INSERT INTO audit_logs
                    (actor_id, actor_username, action, target_type, target_id, status, ip, request_id, detail)
                VALUES (:actorId, :actorUsername, :action, :targetType, :targetId::uuid, :status, :ip,
                        :requestId, :detail::jsonb)
                """, params);
    }

    public List<AuditRow> list(String action, String actor, UUID targetId, int offset, int limit) {
        List<Object> args = new ArrayList<>();
        StringBuilder sb = new StringBuilder("SELECT " + COLS + " FROM audit_logs WHERE 1 = 1");
        if (action != null && !action.isBlank()) {
            sb.append(" AND action LIKE ?");
            args.add(action.trim() + "%");
        }
        if (actor != null && !actor.isBlank()) {
            sb.append(" AND actor_username = ?");
            args.add(actor.trim());
        }
        if (targetId != null) {
            sb.append(" AND target_id = ?::uuid");
            args.add(targetId.toString());
        }
        sb.append(" ORDER BY at DESC, id DESC LIMIT ? OFFSET ?");
        args.add(limit);
        args.add(offset);
        return jdbc.query(sb.toString(), (rs, i) -> new AuditRow(
                rs.getLong("id"),
                rs.getObject("at", OffsetDateTime.class),
                rs.getObject("actor_id", UUID.class),
                rs.getString("actor_username"),
                rs.getString("action"),
                rs.getString("target_type"),
                rs.getObject("target_id", UUID.class),
                rs.getObject("status", Integer.class),
                rs.getString("ip"),
                rs.getString("request_id"),
                rs.getString("detail")), args.toArray());
    }

    public long count(String action, String actor, UUID targetId) {
        List<Object> args = new ArrayList<>();
        StringBuilder sb = new StringBuilder("SELECT count(*) FROM audit_logs WHERE 1 = 1");
        if (action != null && !action.isBlank()) {
            sb.append(" AND action LIKE ?");
            args.add(action.trim() + "%");
        }
        if (actor != null && !actor.isBlank()) {
            sb.append(" AND actor_username = ?");
            args.add(actor.trim());
        }
        if (targetId != null) {
            sb.append(" AND target_id = ?::uuid");
            args.add(targetId.toString());
        }
        Long n = jdbc.queryForObject(sb.toString(), Long.class, args.toArray());
        return n == null ? 0 : n;
    }
}
