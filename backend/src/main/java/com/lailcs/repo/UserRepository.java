package com.lailcs.repo;

import com.lailcs.domain.Rows.UserRow;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** users 表访问。 */
@Repository
public class UserRepository {

    private static final RowMapper<UserRow> MAP = (rs, i) -> new UserRow(
            rs.getObject("id", UUID.class),
            rs.getString("username"),
            rs.getString("password_hash"),
            rs.getString("role"),
            rs.getString("display_name"),
            rs.getBoolean("is_active"),
            rs.getObject("created_at", java.time.OffsetDateTime.class));

    private final JdbcTemplate jdbc;

    public UserRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<UserRow> findByUsername(String username) {
        return jdbc.query("SELECT * FROM users WHERE username = ?", MAP, username).stream().findFirst();
    }

    public Optional<UserRow> findById(UUID id) {
        return jdbc.query("SELECT * FROM users WHERE id = ?", MAP, id).stream().findFirst();
    }

    public boolean existsByUsername(String username) {
        Integer n = jdbc.queryForObject("SELECT count(*) FROM users WHERE username = ?", Integer.class, username);
        return n != null && n > 0;
    }

    public void insert(UUID id, String username, String passwordHash, String displayName, String role) {
        jdbc.update("INSERT INTO users (id, username, password_hash, display_name, role) VALUES (?, ?, ?, ?, ?)",
                id, username, passwordHash, displayName, role);
    }

    public void updateRoleAndActive(UUID id, String role, Boolean active) {
        if (role != null) {
            jdbc.update("UPDATE users SET role = ? WHERE id = ?", role, id);
        }
        if (active != null) {
            jdbc.update("UPDATE users SET is_active = ? WHERE id = ?", active, id);
        }
    }

    public List<UserRow> page(int offset, int limit) {
        return jdbc.query("SELECT * FROM users ORDER BY created_at DESC OFFSET ? LIMIT ?", MAP, offset, limit);
    }

    /** [扩展] 任务分配下拉用：活跃用户按用户名排序。 */
    public List<UserRow> activeUsers() {
        return jdbc.query("SELECT * FROM users WHERE is_active ORDER BY username", MAP);
    }

    public long count() {
        Long n = jdbc.queryForObject("SELECT count(*) FROM users", Long.class);
        return n == null ? 0 : n;
    }
}
