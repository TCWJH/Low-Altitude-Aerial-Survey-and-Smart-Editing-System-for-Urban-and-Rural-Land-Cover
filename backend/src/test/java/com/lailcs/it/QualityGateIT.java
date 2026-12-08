package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 基期质量门：把"这份基期成果能不能用来做变化分析"变成可执行、可解释的检查。
 *
 * <p>它抓的是辐射归一化抓不到的另一半问题——基期的<b>标签</b>错了。实测 Davis 2018 基期把
 * 23.6 万平方米旱地判成水体（占已分类面积 63%，置信度还有 0.79），2022 同位置是光伏板；
 * 两期一减就是"水体变建筑 15 万平方米"的假结论。低置信度规则抓不到它（置信度很高），
 * 只能靠"单一类别占比过高"这种结构性规则。</p>
 *
 * <p>三个约束必须守住：自检结果 <b>不阻断</b> 审核/交付；<b>不混进</b> 人工问题的计数；
 * <b>重复运行</b> 不重复堆积。</p>
 */
class QualityGateIT extends IntegrationTestBase {

    private static final String BIG = "{\"type\":\"Polygon\",\"coordinates\":["
            + "[[117.20,30.90],[117.30,30.90],[117.30,30.98],[117.20,30.98],[117.20,30.90]]]}";
    private static final String SMALL = "{\"type\":\"Polygon\",\"coordinates\":["
            + "[[117.20,30.90],[117.21,30.90],[117.21,30.91],[117.20,30.91],[117.20,30.90]]]}";

    private String token;

    @BeforeEach
    void loginAdmin() {
        token = login(ADMIN, ADMIN_PWD);
    }

    private String taskWithPolygons(String name) {
        String taskId = createTask(token, name);
        uploadTif(token, taskId);
        forceStatus(taskId, "reviewing");
        addPolygon(taskId, 0, 4, BIG, "水体大面积");
        addPolygon(taskId, 1, 2, SMALL, "建筑小块");
        // 让其中一块低置信，覆盖 low_confidence_area 规则
        jdbc.update("UPDATE polygons SET confidence = 0.3 WHERE task_id = ?::uuid AND class_id = 2",
                java.util.UUID.fromString(taskId));
        return taskId;
    }

    private void addPolygon(String taskId, int baseVersion, int classId, String geojson, String reason) {
        var body = Map.of("base_version", baseVersion, "class_id", classId,
                "geometry", parse(geojson), "reason", reason);
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/polygons", body, token);
        assertEquals(201, resp.getStatusCode().value(), resp.getBody());
    }

    @Test
    @DisplayName("自检落库：source=quality_gate、不阻断、与人工问题分开计数")
    void gatePersistsFindingsWithoutBlocking() {
        String taskId = taskWithPolygons("质量门用例");
        // 先让审核员提一条人工问题，验证两类问题互不干扰
        String reviewer = login(REVIEWER, "123456");
        ResponseEntity<String> manual = post("/api/v1/tasks/" + taskId + "/issues", Map.of(
                "point", java.util.List.of(117.21, 30.91),
                "category", "boundary",
                "comment", "人工提的问题",
                "blocking", true), reviewer);
        assertEquals(200, manual.getStatusCode().value(), manual.getBody());

        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/quality-gate", null, token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode report = parse(resp.getBody());

        assertEquals(4, report.path("summary").path("checked").asInt(), "四条规则都应执行：" + report);
        JsonNode findings = report.path("findings");
        assertTrue(findings.size() >= 2, "大面积单类 + 低置信度应当各触发一条：" + report);

        // 落库与计数：自检与人工分开
        JsonNode counts = parse(get("/api/v1/tasks/" + taskId + "/issues/counts", token).getBody());
        assertEquals(1, counts.path("manual").asLong(), "人工问题计数不能被自检污染：" + counts);
        assertEquals(findings.size(), counts.path("quality_gate").asLong(), "自检条数应与运行结果一致：" + counts);
        // 后端全局用 SNAKE_CASE 序列化，字段名是 open_by_source（不是 openBySource）
        assertEquals(findings.size(), report.path("open_by_source").path("quality_gate").asLong());

        JsonNode issues = parse(get("/api/v1/tasks/" + taskId + "/issues?source=quality_gate", token).getBody());
        assertEquals(findings.size(), issues.size());
        for (JsonNode issue : issues) {
            assertEquals("quality_gate", issue.path("source").asText());
            assertFalse(issue.path("blocking").asBoolean(), "自检问题只提示，不阻断");
            assertFalse(issue.path("severity").asText().isBlank());
            assertNotNull(issue.path("rule_code").asText());
        }

        // 自检不阻断审核：reviewing 任务仍能提交审核（没有新增阻断问题）
        ResponseEntity<String> submit = post("/api/v1/tasks/" + taskId + "/submit", Map.of(), token);
        assertEquals(200, submit.getStatusCode().value(), "自检不应阻止提交审核：" + submit.getBody());
    }

    @Test
    @DisplayName("重复运行：先清上一轮 open 结果，不会越积越多")
    void gateRerunIsIdempotent() {
        String taskId = taskWithPolygons("质量门幂等用例");

        JsonNode first = parse(post("/api/v1/tasks/" + taskId + "/quality-gate", null, token).getBody());
        long firstCount = countQualityIssues(taskId);
        assertEquals(first.path("findings").size(), firstCount);

        JsonNode second = parse(post("/api/v1/tasks/" + taskId + "/quality-gate", null, token).getBody());
        long secondCount = countQualityIssues(taskId);
        assertEquals(firstCount, secondCount, "重跑不应重复写库");
        assertEquals(second.path("findings").size(), secondCount);
    }

    @Test
    @DisplayName("非参与人不能跑别人任务的自检：按不可见处理（404，不暴露任务是否存在）")
    void gateRejectsOutsider() {
        String taskId = taskWithPolygons("质量门权限用例");

        post("/api/v1/auth/register",
                Map.of("username", "outsider", "password", "secret123", "display_name", "外人"), null);
        String outsider = login("outsider", "secret123");

        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/quality-gate", null, outsider);
        // 权限层对"别人的任务"统一回 404 而不是 403：403 会告诉对方这个 ID 是存在的。
        assertEquals(404, resp.getStatusCode().value(), "非参与人不应看到他人成果的自检：" + resp.getBody());
    }

    private long countQualityIssues(String taskId) {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM review_issues WHERE task_id = ?::uuid AND source = 'quality_gate'",
                Long.class, java.util.UUID.fromString(taskId));
        return count == null ? 0 : count;
    }
}
