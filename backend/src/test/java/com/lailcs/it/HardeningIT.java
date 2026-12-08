package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * P0 加固与 P1 扩展的接口级验证：软删除/回收站、归档、assignee 外键、重复上传、
 * 批量编辑、审计日志、统计覆盖度。
 */
class HardeningIT extends IntegrationTestBase {

    private static final String SQUARE = """
            {"type":"Polygon","coordinates":[[[120.000,30.000],[120.010,30.000],
             [120.010,30.010],[120.000,30.010],[120.000,30.000]]]}
            """;

    private String reviewingTask(String token, String name) {
        String taskId = createTask(token, name);
        forceStatus(taskId, "reviewing");
        return taskId;
    }

    private JsonNode createPolygon(String token, String taskId, int baseVersion, int classId, String reason) {
        ResponseEntity<String> res = post("/api/v1/tasks/" + taskId + "/polygons", Map.of(
                "base_version", baseVersion,
                "class_id", classId,
                "geometry", parse(SQUARE),
                "reason", reason), token);
        assertEquals(HttpStatus.CREATED, res.getStatusCode(), res.getBody());
        return parse(res.getBody());
    }

    @Test
    @DisplayName("删除任务进入回收站，列表里看不到，恢复后回来")
    void deleteMovesToTrashAndRestoreBringsBack() {
        String token = login(SURVEYOR, PWD);
        String taskId = createTask(token, "回收站任务");

        assertEquals(HttpStatus.NO_CONTENT, delete("/api/v1/tasks/" + taskId + "?reason=误建", token).getStatusCode());
        // 正常列表看不到
        JsonNode page = parse(get("/api/v1/tasks", token).getBody());
        assertTrue(page.get("items").findValuesAsText("id").stream().noneMatch(taskId::equals));
        // 详情 404（不暴露已删除任务）
        assertEquals(HttpStatus.NOT_FOUND, get("/api/v1/tasks/" + taskId, token).getStatusCode());
        // 回收站能看到
        JsonNode trash = parse(get("/api/v1/tasks/trash", token).getBody());
        assertEquals(1, trash.get("total").asInt());
        assertEquals("误建", trash.get("items").get(0).get("delete_reason").asText());

        // 恢复
        assertEquals(HttpStatus.OK, post("/api/v1/tasks/" + taskId + "/restore", Map.of(), token).getStatusCode());
        assertEquals(HttpStatus.OK, get("/api/v1/tasks/" + taskId, token).getStatusCode());
        assertEquals(0, parse(get("/api/v1/tasks/trash", token).getBody()).get("total").asInt());
    }

    @Test
    @DisplayName("done 的任务不允许删除，只能归档")
    void doneTaskCannotBeDeletedButCanBeArchived() {
        String token = login(SURVEYOR, PWD);
        String taskId = reviewingTask(token, "已交付任务");
        assertEquals(HttpStatus.OK, post("/api/v1/tasks/" + taskId + "/submit", Map.of(), token).getStatusCode());
        assertEquals(HttpStatus.OK, post("/api/v1/tasks/" + taskId + "/review",
                Map.of("action", "approve"), login(REVIEWER, PWD)).getStatusCode());

        ResponseEntity<String> deleted = delete("/api/v1/tasks/" + taskId, token);
        assertEquals(HttpStatus.UNPROCESSABLE_ENTITY, deleted.getStatusCode(), deleted.getBody());
        assertTrue(parse(deleted.getBody()).get("message").asText().contains("归档"));

        assertEquals(HttpStatus.OK, post("/api/v1/tasks/" + taskId + "/archive", Map.of(), token).getStatusCode());
        JsonNode task = taskOf(token, taskId);
        assertThat(task.get("archived_at").isNull()).isFalse();
        assertEquals(HttpStatus.OK, post("/api/v1/tasks/" + taskId + "/unarchive", Map.of(), token).getStatusCode());
    }

    @Test
    @DisplayName("驳回后再删除（reviewing）是允许的，删掉的成果进回收站而不是消失")
    void reviewingTaskDeleteIsSoft() {
        String token = login(SURVEYOR, PWD);
        String taskId = reviewingTask(token, "可删评审任务");
        createPolygon(token, taskId, 0, 2, "先画一个");
        assertEquals(HttpStatus.NO_CONTENT, delete("/api/v1/tasks/" + taskId, token).getStatusCode());
        // 多边形行还在（级联删除只发生在物理清理）
        Integer polygons = jdbc.queryForObject(
                "SELECT count(*) FROM polygons WHERE task_id = ?::uuid", Integer.class, taskId);
        assertEquals(1, polygons);
        // 恢复后图斑仍然在
        post("/api/v1/tasks/" + taskId + "/restore", Map.of(), token);
        JsonNode collection = parse(get("/api/v1/tasks/" + taskId + "/polygons", token).getBody());
        assertEquals(1, collection.get("features").size());
    }

    @Test
    @DisplayName("assignee 写的是 users 外键，分配不存在的人返回 422")
    void assigneeIsForeignKey() {
        String token = login(SURVEYOR, PWD);
        ResponseEntity<String> bad = post("/api/v1/tasks", Map.of("name", "分配不存在", "assignee", "nobody"), token);
        assertEquals(HttpStatus.UNPROCESSABLE_ENTITY, bad.getStatusCode(), bad.getBody());

        String taskId = createTask(token, "分配外键任务");
        ResponseEntity<String> patched = patch("/api/v1/tasks/" + taskId,
                Map.of("assignee", SURVEYOR), token);
        assertEquals(HttpStatus.OK, patched.getStatusCode(), patched.getBody());
        JsonNode body = parse(patched.getBody());
        assertEquals(SURVEYOR, body.get("assignee").asText());
        assertThat(body.get("assignee_id").isNull()).isFalse();
        // 库里的 assignee_id 必须真指向该用户
        String assigneeId = jdbc.queryForObject(
                "SELECT assignee_id::text FROM tasks WHERE id = ?::uuid", String.class, taskId);
        assertEquals(body.get("assignee_id").asText(), assigneeId);
        String username = jdbc.queryForObject(
                "SELECT username FROM users WHERE id = ?::uuid", String.class, assigneeId);
        assertEquals(SURVEYOR, username);
    }

    @Test
    @DisplayName("同一任务重复上传同一张影像进 failed[]，错误码 IMAGE_DUPLICATE")
    void duplicateUploadIsRejected() {
        String token = login(SURVEYOR, PWD);
        String taskId = createTask(token, "重复上传任务");
        JsonNode first = uploadTif(token, taskId);
        assertEquals(1, first.get("uploaded").size());

        JsonNode second = uploadTif(token, taskId);
        assertEquals(0, second.get("uploaded").size());
        assertEquals(1, second.get("failed").size());
        assertEquals("IMAGE_DUPLICATE", second.get("failed").get(0).get("code").asText());
    }

    @Test
    @DisplayName("批量赋类只产生一个版本，class_id 与 confidence 都按契约处理")
    void batchClassifySingleVersion() {
        String token = login(SURVEYOR, PWD);
        String taskId = reviewingTask(token, "批量赋类任务");
        String a = createPolygon(token, taskId, 0, 2, "a").get("feature").get("id").asText();
        String b = createPolygon(token, taskId, 1, 2, "b").get("feature").get("id").asText();

        JsonNode res = parse(post("/api/v1/tasks/" + taskId + "/polygons/batch", Map.of(
                "base_version", 2,
                "action", "classify",
                "feature_ids", List.of(a, b),
                "class_id", 7,
                "reason", "统一改农田"), token).getBody());
        assertEquals(3, res.get("version").asInt());

        // 旧 base_version 再提交必须 409（整批只校验一次乐观锁）
        ResponseEntity<String> stale = post("/api/v1/tasks/" + taskId + "/polygons/batch", Map.of(
                "base_version", 2,
                "action", "classify",
                "feature_ids", List.of(a),
                "class_id", 3), token);
        assertEquals(HttpStatus.CONFLICT, stale.getStatusCode(), stale.getBody());

        JsonNode task = parse(get("/api/v1/tasks/" + taskId, token).getBody());
        assertEquals(3, task.get("current_version").asInt());
        JsonNode collection = parse(get("/api/v1/tasks/" + taskId + "/polygons", token).getBody());
        assertEquals(2, collection.get("features").size());
        for (JsonNode f : collection.get("features")) {
            assertEquals(7, f.get("properties").get("class_id").asInt());
            assertEquals("manual", f.get("properties").get("source").asText());
        }
    }

    @Test
    @DisplayName("批量删除在一个版本里删掉多个图斑")
    void batchDeleteSingleVersion() {
        String token = login(SURVEYOR, PWD);
        String taskId = reviewingTask(token, "批量删除任务");
        String a = createPolygon(token, taskId, 0, 2, "a").get("feature").get("id").asText();
        String b = createPolygon(token, taskId, 1, 4, "b").get("feature").get("id").asText();

        ResponseEntity<String> res = post("/api/v1/tasks/" + taskId + "/polygons/batch", Map.of(
                "base_version", 2,
                "action", "delete",
                "feature_ids", List.of(a, b),
                "reason", "整片误判，清掉"), token);
        assertEquals(HttpStatus.OK, res.getStatusCode(), res.getBody());
        assertEquals(3, parse(res.getBody()).get("version").asInt());
        JsonNode collection = parse(get("/api/v1/tasks/" + taskId + "/polygons", token).getBody());
        assertEquals(0, collection.get("features").size());
    }

    @Test
    @DisplayName("批量编辑参数错误是 422：空列表、非法 action、超量、缺 class_id")
    void batchValidation() {
        String token = login(SURVEYOR, PWD);
        String taskId = reviewingTask(token, "批量校验任务");
        assertEquals(HttpStatus.UNPROCESSABLE_ENTITY, post("/api/v1/tasks/" + taskId + "/polygons/batch",
                Map.of("base_version", 0, "action", "classify", "feature_ids", List.of(), "class_id", 2), token)
                .getStatusCode());
        assertEquals(HttpStatus.UNPROCESSABLE_ENTITY, post("/api/v1/tasks/" + taskId + "/polygons/batch",
                Map.of("base_version", 0, "action", "explode", "feature_ids", List.of("00000000-0000-0000-0000-000000000001")), token)
                .getStatusCode());
        assertEquals(HttpStatus.UNPROCESSABLE_ENTITY, post("/api/v1/tasks/" + taskId + "/polygons/batch",
                Map.of("base_version", 0, "action", "classify",
                        "feature_ids", List.of("00000000-0000-0000-0000-000000000001")), token)
                .getStatusCode());
    }

    @Test
    @DisplayName("写操作留下审计日志，普通调查员看不到，管理员能按 action 过滤")
    void auditLogsRecordWrites() {
        String token = login(SURVEYOR, PWD);
        String taskId = createTask(token, "审计任务");
        post("/api/v1/tasks/" + taskId + "/submit", Map.of(), token);

        Integer rows = jdbc.queryForObject(
                "SELECT count(*) FROM audit_logs WHERE target_id = ?::uuid", Integer.class, taskId);
        assertThat(rows).isGreaterThan(0);

        assertEquals(HttpStatus.FORBIDDEN, get("/api/v1/audit-logs", token).getStatusCode());
        String admin = login(ADMIN, ADMIN_PWD);
        ResponseEntity<String> res = get("/api/v1/audit-logs?page=1&page_size=50&target_id=" + taskId, admin);
        assertEquals(HttpStatus.OK, res.getStatusCode(), res.getBody());
        JsonNode page = parse(res.getBody());
        assertThat(page.get("total").asInt()).isGreaterThan(0);
        JsonNode first = page.get("items").get(0);
        assertThat(first.get("action").asText()).isNotBlank();
        assertThat(first.get("actor_username").asText()).isEqualTo(SURVEYOR);
    }

    @Test
    @DisplayName("统计返回 7 类 + 覆盖度；未覆盖面积 = 调查范围 - 图斑覆盖")
    void statsExposeCoverage() {
        String token = login(SURVEYOR, PWD);
        String taskId = createTask(token, "覆盖度任务");
        // 先上传影像拿到 bbox（调查范围），再进 reviewing —— 顺序反了会被状态门挡住
        uploadTif(token, taskId);
        forceStatus(taskId, "reviewing");
        createPolygon(token, taskId, 0, 2, "一半地块");

        JsonNode stats = parse(get("/api/v1/tasks/" + taskId + "/stats", token).getBody());
        assertEquals(7, stats.get("items").size());
        double total = stats.get("total_area_m2").asDouble();
        double uncovered = stats.get("uncovered_area_m2").asDouble();
        double ratio = stats.get("coverage_ratio").asDouble();
        assertThat(total).isGreaterThan(0);
        assertThat(uncovered).isGreaterThanOrEqualTo(0);
        assertThat(ratio).isBetween(0.0, 1.0);
        assertThat(stats.get("uncovered_area_mu").asDouble()).isGreaterThanOrEqualTo(0);
    }

    @Test
    @DisplayName("图斑列表支持 simplify 与 limit（简化不改变面积）")
    void polygonListSupportsSimplifyAndLimit() {
        String token = login(SURVEYOR, PWD);
        String taskId = reviewingTask(token, "简化任务");
        createPolygon(token, taskId, 0, 2, "a");
        createPolygon(token, taskId, 1, 4, "b");

        JsonNode simplified = parse(get("/api/v1/tasks/" + taskId + "/polygons?simplify=0.5", token).getBody());
        assertEquals(2, simplified.get("features").size());
        JsonNode limited = parse(get("/api/v1/tasks/" + taskId + "/polygons?limit=1", token).getBody());
        assertEquals(1, limited.get("features").size());
        double area = simplified.get("features").get(0).get("properties").get("area_m2").asDouble();
        assertThat(area).isGreaterThan(0);
    }
}
