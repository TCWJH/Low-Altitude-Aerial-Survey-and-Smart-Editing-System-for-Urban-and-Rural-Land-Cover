package com.lailcs.web;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 健康检查。GET /api/v1/health —— 与 Python 版返回完全一致，前端/脚本无需改动。
 */
@RestController
@RequestMapping("/api/v1")
public class HealthController {

    private final JdbcTemplate jdbc;

    public HealthController(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", "ok");
        body.put("service", "backend");
        body.put("version", "1.0.0");
        return body;
    }

    /** 数据库连通性（运维排查用，不在契约里，不加鉴权只读一行）。 */
    @GetMapping("/health/db")
    public Map<String, Object> dbHealth() {
        Integer one = jdbc.queryForObject("SELECT 1", Integer.class);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", one != null && one == 1 ? "ok" : "error");
        body.put("version", jdbc.queryForObject("SELECT current_setting('server_version')", String.class));
        body.put("postgis", jdbc.queryForObject("SELECT postgis_version()", String.class));
        return body;
    }
}
