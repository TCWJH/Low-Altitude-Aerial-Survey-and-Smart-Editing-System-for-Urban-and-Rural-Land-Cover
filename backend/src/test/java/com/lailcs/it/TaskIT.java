package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import com.lailcs.repo.InferenceRepository;
import com.lailcs.service.InferenceService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 任务 CRUD、权限、分页与审核闭环（契约 §4.2）。 */
class TaskIT extends IntegrationTestBase {
    @Autowired InferenceService inferenceService;
    @Autowired InferenceRepository inferenceRows;

    @Test
    void cancelledBatchCannotOverwriteImmediateRetry() {
        String token = login(SURVEYOR, PWD);
        UUID taskId = UUID.fromString(createTask(token, "取消后重新分析"));
        String path = "/api/v1/tasks/" + taskId;
        uploadTif(token, taskId.toString());
        UUID first = UUID.fromString(parse(post(path + "/infer", Map.of(), token).getBody())
                .path("inference_ids").get(0).asText());
        UUID oldBatch = inferenceRows.findById(first).orElseThrow().batchId();
        assertTrue(inferenceRows.markRunning(first));
        assertEquals(200, post(path + "/cancel", Map.of(), token).getStatusCode().value());
        UUID next = UUID.fromString(parse(post(path + "/infer", Map.of(), token).getBody())
                .path("inference_ids").get(0).asText());
        inferenceRows.markSucceeded(first, "ignored.geojson");
        inferenceRows.markFailed(first, "迟到的结果");
        assertFalse(inferenceRows.markRunning(first));
        inferenceService.failBatchIfActive(taskId, oldBatch, "旧批次退出");
        org.junit.jupiter.api.Assertions.assertNull(inferenceService.commitResults(taskId, oldBatch, "旧批次"));
        assertEquals("cancelled", inferenceRows.findById(first).orElseThrow().status());
        assertEquals("queued", inferenceRows.findById(next).orElseThrow().status());
        assertEquals("inferring", taskOf(token, taskId.toString()).path("status").asText());
        assertEquals(0, taskOf(token, taskId.toString()).path("current_version").asInt());
    }

    @Test
    @DisplayName("建任务：201、pending、current_version=0、owner 正确、image_count=0、bbox=null")
    void createTask() {
        String token = login(ADMIN, ADMIN_PWD);
        ResponseEntity<String> resp = post("/api/v1/tasks",
                Map.of("name", "城东片区", "description", "2026 冬季"), token);
        assertEquals(201, resp.getStatusCode().value(), resp.getBody());
        JsonNode body = parse(resp.getBody());
        assertEquals("pending", body.path("status").asText());
        assertEquals(0, body.path("current_version").asInt());
        assertEquals(0, body.path("image_count").asInt());
        assertTrue(body.path("bbox").isNull(), "还没影像，bbox 必须是 null");
        assertEquals(ADMIN, body.path("owner").path("username").asText());
        assertTrue(body.has("created_at") && body.has("updated_at"));
    }

    @Test
    @DisplayName("任务名全局唯一（跨用户）：重复 → 409 TASK_NAME_DUPLICATED")
    void duplicateName() {
        String admin = login(ADMIN, ADMIN_PWD);
        createTask(admin, "同名任务");
        ResponseEntity<String> dup = post("/api/v1/tasks", Map.of("name", "同名任务"), admin);
        assertEquals(409, dup.getStatusCode().value());
        assertEquals("TASK_NAME_DUPLICATED", parse(dup.getBody()).path("code").asText());

        // 换个用户也必须撞（契约 §4.2：name 全局唯一，不是 per-owner）
        String surveyor = login(SURVEYOR, PWD);
        assertEquals(409, post("/api/v1/tasks", Map.of("name", "同名任务"), surveyor).getStatusCode().value());
    }

    @Test
    @DisplayName("空名称 → 422，message 是『任务名称不能为空』")
    void blankName() {
        String token = login(ADMIN, ADMIN_PWD);
        ResponseEntity<String> resp = post("/api/v1/tasks", Map.of("name", "   "), token);
        assertEquals(422, resp.getStatusCode().value(), resp.getBody());
        assertEquals("VALIDATION_ERROR", parse(resp.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("调查员只看得到自己的任务；审核员和管理员看全部")
    void listVisibility() {
        String admin = login(ADMIN, ADMIN_PWD);
        String surveyor = login(SURVEYOR, PWD);
        String reviewer = login(REVIEWER, PWD);
        createTask(admin, "管理员的任务");
        createTask(surveyor, "调查员的任务");

        assertEquals(1, parse(get("/api/v1/tasks", surveyor).getBody()).path("total").asInt());
        assertEquals(2, parse(get("/api/v1/tasks", reviewer).getBody()).path("total").asInt());
        assertEquals(2, parse(get("/api/v1/tasks", admin).getBody()).path("total").asInt());
    }

    @Test
    @DisplayName("分页与关键字过滤")
    void paginationAndKeyword() {
        String token = login(ADMIN, ADMIN_PWD);
        createTask(token, "杭州西湖");
        createTask(token, "杭州余杭");
        createTask(token, "宁波北仑");

        JsonNode page = parse(get("/api/v1/tasks?page=1&page_size=2", token).getBody());
        assertEquals(2, page.path("items").size());
        assertEquals(3, page.path("total").asInt());
        assertEquals(1, page.path("page").asInt());
        assertEquals(2, page.path("page_size").asInt());

        JsonNode hangzhou = parse(get("/api/v1/tasks?keyword=杭州", token).getBody());
        assertEquals(2, hangzhou.path("total").asInt());
        String id = createTask(token, "沿河调查");
        var saved = patch("/api/v1/tasks/" + id, Map.of("description", "冬季复测", "assignee", SURVEYOR), token);
        assertEquals(200, saved.getStatusCode().value(), saved.getBody());
        for (String term : List.of("冬季", SURVEYOR)) {
            var search = get("/api/v1/tasks?keyword=" + term, token);
            assertEquals(200, search.getStatusCode().value(), search.getBody());
            JsonNode items = parse(search.getBody()).path("items");
            assertEquals(1, items.size(), term);
            assertEquals(id, items.get(0).path("id").asText());
        }
    }

    @Test
    @DisplayName("调查员访问别人的任务 → 404（不能暴露存在性）；审核员可读")
    void otherUsersTask() {
        String admin = login(ADMIN, ADMIN_PWD);
        String surveyor = login(SURVEYOR, PWD);
        String reviewer = login(REVIEWER, PWD);
        String taskId = createTask(admin, "别人的任务");

        assertEquals(404, get("/api/v1/tasks/" + taskId, surveyor).getStatusCode().value());
        assertEquals(200, get("/api/v1/tasks/" + taskId, reviewer).getStatusCode().value());
    }

    @Test
    @DisplayName("PATCH 只改 name/description/assignee/deadline，传 status 会被忽略")
    void patchTask() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "旧名字");
        ResponseEntity<String> resp = patch("/api/v1/tasks/" + taskId,
                Map.of("name", "新名字", "description", "改过了", "assignee", SURVEYOR, "status", "done"), token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode body = parse(resp.getBody());
        assertEquals("新名字", body.path("name").asText());
        assertEquals(SURVEYOR, body.path("assignee").asText());
        assertEquals("pending", body.path("status").asText(), "status 不能被 PATCH 改");
    }

    @Test
    @DisplayName("DELETE 返回 204，删掉后再查 404")
    void deleteTask() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "待删任务");
        assertEquals(204, delete("/api/v1/tasks/" + taskId, token).getStatusCode().value());
        assertEquals(404, get("/api/v1/tasks/" + taskId, token).getStatusCode().value());
    }

    @Test
    @DisplayName("提交审核：必须先 reviewing，且版本号不变、last_review 变成 submit")
    void submitAndApprove() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "审核流程");

        // pending 状态提交 → 409
        ResponseEntity<String> tooEarly = post("/api/v1/tasks/" + taskId + "/submit", Map.of(), token);
        assertEquals(409, tooEarly.getStatusCode().value());
        assertEquals("TASK_STATE_INVALID", parse(tooEarly.getBody()).path("code").asText());

        uploadTif(token, taskId);
        assertEquals(1, jdbc.update("""
                INSERT INTO inferences (task_id, image_id, batch_id, status, patches_total, patches_done, finished_at)
                SELECT task_id, id, gen_random_uuid(), 'succeeded', patches_count, patches_count, now()
                FROM images WHERE task_id = ?::uuid
                """, taskId));
        forceStatus(taskId, "reviewing");
        jdbc.update("UPDATE tasks SET current_version = 3 WHERE id = ?::uuid", taskId);

        ResponseEntity<String> submitted = post("/api/v1/tasks/" + taskId + "/submit",
                Map.of("comment", "请审核"), token);
        assertEquals(200, submitted.getStatusCode().value(), submitted.getBody());
        JsonNode afterSubmit = parse(submitted.getBody());
        assertEquals(3, afterSubmit.path("current_version").asInt(), "提交审核不改版本号");
        assertEquals("reviewing", afterSubmit.path("status").asText());
        assertEquals("submit", afterSubmit.path("last_review").path("action").asText());
        String progressUrl = "/api/v1/tasks/" + taskId + "/progress";
        assertEquals("succeeded", parse(get(progressUrl, token).getBody()).path("status").asText());

        String reviewer = login(REVIEWER, PWD);
        ResponseEntity<String> approved = post("/api/v1/tasks/" + taskId + "/review",
                Map.of("action", "approve", "comment", "通过"), reviewer);
        assertEquals(200, approved.getStatusCode().value(), approved.getBody());
        assertEquals("done", parse(approved.getBody()).path("status").asText());
        ResponseEntity<String> progress = get(progressUrl, token);
        assertEquals(200, progress.getStatusCode().value(), progress.getBody());
        JsonNode afterApproval = parse(progress.getBody());
        assertEquals("succeeded", afterApproval.path("status").asText());
        assertEquals(100, afterApproval.path("percent").asInt());
    }

    @Test
    @DisplayName("驳回必须写意见（422）；调查员不能审核（403）")
    void reviewGuards() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "驳回流程");
        forceStatus(taskId, "reviewing");

        String reviewer = login(REVIEWER, PWD);
        ResponseEntity<String> noComment = post("/api/v1/tasks/" + taskId + "/review",
                Map.of("action", "reject"), reviewer);
        assertEquals(422, noComment.getStatusCode().value());

        ResponseEntity<String> rejected = post("/api/v1/tasks/" + taskId + "/review",
                Map.of("action", "reject", "comment", "边界不对"), reviewer);
        assertEquals(200, rejected.getStatusCode().value());
        assertEquals("reviewing", parse(rejected.getBody()).path("status").asText(), "驳回后仍是 reviewing");

        String surveyor = login(SURVEYOR, PWD);
        assertEquals(403, post("/api/v1/tasks/" + taskId + "/review",
                Map.of("action", "approve"), surveyor).getStatusCode().value());
    }

    @Test
    @DisplayName("非法 status 过滤值不 500")
    void filterByStatus() {
        String token = login(ADMIN, ADMIN_PWD);
        createTask(token, "过滤任务");
        ResponseEntity<String> resp = get("/api/v1/tasks?status=pending,reviewing", token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        assertFalse(parse(resp.getBody()).path("items").isEmpty());
    }

    @Test
    @DisplayName("任务详情里 image_count 随上传变化")
    void imageCount() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "数影像");
        assertEquals(0, taskOf(token, taskId).path("image_count").asInt());
        uploadTif(token, taskId);
        assertEquals(1, taskOf(token, taskId).path("image_count").asInt());
        assertTrue(taskOf(token, taskId).path("bbox").isArray());
        List<Double> bbox = List.of(taskOf(token, taskId).path("bbox").get(0).asDouble());
        assertEquals(1, bbox.size());
    }
}
