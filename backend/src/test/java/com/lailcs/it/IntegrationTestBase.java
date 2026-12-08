package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

/**
 * 接口级集成测试基类：真实 Spring 上下文 + 真实 PostgreSQL/PostGIS（容器里的 lailcs_it 库）。
 *
 * <p>为什么不用 Testcontainers 起库：本机 Docker 已经在跑 compose 栈，再起一个 PostGIS
 * 只是把同一件事做两遍（而且镜像 200MB）。测试直接连 <b>独立的 lailcs_it 库</b>，
 * 每个用例前 TRUNCATE 业务表，账号由 DbInitializer/SeedConfig 自举，互不污染。
 *
 * <p>跑法：先 `docker compose up -d db`，再
 * <pre>mvn test -Dtest='*IT'</pre>
 * 或者指定别的库：`-Dit.db.url=jdbc:postgresql://localhost:5432/lailcs_it`。
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
public abstract class IntegrationTestBase {

    /** 测试库里不会动的三张表之外，其余每例清空。 */
    private static final String TRUNCATE =
            "TRUNCATE reviews, versions, polygons, inferences, images, tasks RESTART IDENTITY CASCADE";

    protected static final String ADMIN = "admin";
    protected static final String ADMIN_PWD = "admin123";
    protected static final String SURVEYOR = "surveyor1";
    protected static final String REVIEWER = "reviewer1";
    protected static final String PWD = "123456";

    @LocalServerPort
    protected int port;

    @Autowired
    protected TestRestTemplate rest;

    @Autowired
    protected JdbcTemplate jdbc;

    protected final ObjectMapper json = new ObjectMapper();

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry registry) {
        String dbUrl = System.getProperty("it.db.url", "jdbc:postgresql://localhost:5432/lailcs_it");
        registry.add("spring.datasource.url", () -> dbUrl);
        registry.add("spring.datasource.username", () -> System.getProperty("it.db.user", "lailcs"));
        registry.add("spring.datasource.password",
                () -> System.getProperty("it.db.password", System.getenv().getOrDefault("DB_PASSWORD", "changeme")));
        // 每个测试进程用独立的数据目录，避免踩到开发时容器里的 /data
        registry.add("app.data-dir", () -> "target/it-data");
        registry.add("app.upload-dir", () -> "target/it-data/uploads");
        registry.add("app.preview-dir", () -> "target/it-data/previews");
        registry.add("app.result-dir", () -> "target/it-data/results");
        registry.add("app.report-dir", () -> "target/it-data/reports");
        registry.add("app.jwt-secret", () -> "it-secret-0123456789abcdef0123456789");
        // 测试跑在主机上，Redis 在容器里：默认 host 是 compose 服务名 redis，主机解析不到。
        registry.add("spring.data.redis.host", () -> System.getProperty("it.redis.host", "localhost"));
        registry.add("spring.data.redis.port", () -> Integer.getInteger("it.redis.port", 6379));
        // 用 1 号库，别和开发时容器里的缓存/进度频道混在一起
        registry.add("spring.data.redis.database", () -> 1);
    }

    @BeforeAll
    static void ensureTif() throws Exception {
        Path tif = Path.of("target", "test-2048.tif");
        if (!Files.exists(tif) || Files.size(tif) < 1024 * 1024) {
            MakeTifTest generator = new MakeTifTest();
            generator.writeTestTiff();
        }
    }

    @BeforeEach
    void cleanBusinessTables() {
        jdbc.execute(TRUNCATE);
        // 账号表不清空（种子账号由 SeedConfig 建），但要把上一个用例造成的影响复位：
        // 否则"停用账号"用例会把 surveyor1 关掉，后续用例随机失败（JUnit 方法顺序不保证）。
        jdbc.update("UPDATE users SET is_active = true WHERE is_active = false");
        // 审计日志按 actor_id 引用 users，且 login 会写一条：不先清掉临时账号的审计行，
        // 下面 DELETE users 会报 audit_logs_actor_id_fkey（只有用例里注册过账号才会触发）。
        jdbc.update("DELETE FROM audit_logs WHERE actor_id IN "
                + "(SELECT id FROM users WHERE username NOT IN ('admin','surveyor1','reviewer1'))");
        jdbc.update("DELETE FROM users WHERE username NOT IN ('admin','surveyor1','reviewer1')");
    }

    // ---------------- HTTP helpers ----------------

    protected String url(String path) {
        return "http://localhost:" + port + path;
    }

    protected JsonNode parse(String body) {
        try {
            return json.readTree(body == null ? "{}" : body);
        } catch (Exception e) {
            throw new IllegalStateException("响应不是合法 JSON: " + body, e);
        }
    }

    protected String login(String username, String password) {
        ResponseEntity<String> resp = rest.postForEntity(url("/api/v1/auth/login"),
                jsonEntity(Map.of("username", username, "password", password), null), String.class);
        assertEquals(200, resp.getStatusCode().value(), "登录失败: " + resp.getBody());
        JsonNode body = parse(resp.getBody());
        assertEquals("bearer", body.path("token_type").asText());
        assertNotNull(body.path("access_token").asText());
        return body.path("access_token").asText();
    }

    protected HttpHeaders auth(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        if (token != null) {
            headers.setBearerAuth(token);
        }
        return headers;
    }

    protected HttpEntity<String> jsonEntity(Object body, String token) {
        try {
            return new HttpEntity<>(json.writeValueAsString(body), auth(token));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    protected ResponseEntity<String> get(String path, String token) {
        return rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(auth(token)), String.class);
    }

    protected ResponseEntity<String> post(String path, Object body, String token) {
        return rest.exchange(url(path), HttpMethod.POST, jsonEntity(body, token), String.class);
    }

    protected ResponseEntity<String> patch(String path, Object body, String token) {
        return rest.exchange(url(path), HttpMethod.PATCH, jsonEntity(body, token), String.class);
    }

    protected ResponseEntity<String> delete(String path, String token) {
        return rest.exchange(url(path), HttpMethod.DELETE, new HttpEntity<>(auth(token)), String.class);
    }

    /** 二进制响应（PDF、shapefile zip）用；String 转换会把字节按 ISO-8859-1 糟蹋掉。 */
    protected ResponseEntity<byte[]> getBytes(String path, String token) {
        return rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(auth(token)), byte[].class);
    }

    /** 建任务并返回 task_id。 */
    protected String createTask(String token, String name) {
        ResponseEntity<String> resp = post("/api/v1/tasks", Map.of("name", name), token);
        assertEquals(201, resp.getStatusCode().value(), "建任务失败: " + resp.getBody());
        return parse(resp.getBody()).path("id").asText();
    }

    /** 上传 target/test-2048.tif，返回上传结果 JSON（uploaded/failed）。 */
    protected JsonNode uploadTif(String token, String taskId) {
        byte[] bytes;
        try {
            bytes = Files.readAllBytes(Path.of("target", "test-2048.tif"));
        } catch (Exception e) {
            throw new IllegalStateException("缺少 target/test-2048.tif，先跑 MakeTifTest", e);
        }
        HttpHeaders headers = auth(token);
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);
        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        form.add("files", new ByteArrayResource(bytes) {
            @Override
            public String getFilename() {
                return "terrain.tif";
            }
        });
        ResponseEntity<String> resp = rest.exchange(url("/api/v1/tasks/" + taskId + "/images"),
                HttpMethod.POST, new HttpEntity<>(form, headers), String.class);
        assertEquals(201, resp.getStatusCode().value(), "上传失败: " + resp.getBody());
        return parse(resp.getBody());
    }

    /** 直接把任务改成某个状态（跳过多余的上传/推理步骤，专测多边形与导出）。 */
    protected void forceStatus(String taskId, String status) {
        jdbc.update("UPDATE tasks SET status = ? WHERE id = ?::uuid", status, taskId);
    }

    protected JsonNode taskOf(String token, String taskId) {
        ResponseEntity<String> resp = get("/api/v1/tasks/" + taskId, token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        return parse(resp.getBody());
    }

    protected File fileOf(String relative) {
        return Path.of("target", "it-data", relative).toFile();
    }
}
