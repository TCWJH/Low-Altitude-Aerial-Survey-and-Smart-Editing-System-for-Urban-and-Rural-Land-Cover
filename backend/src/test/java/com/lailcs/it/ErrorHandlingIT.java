package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 错误路径回归：客户端用错参数时必须拿到 4xx + 统一错误体，不能是 500。
 *
 * <p>这一组用例来自 2026-12-07 的独立审计：`DELETE /polygons/{id}` 漏传 base_version
 * 当时返回的是 500「服务器内部错误」，因为 MethodArgumentResolver 抛的
 * MissingServletRequestParameterException 没有对应的 @ExceptionHandler。
 * 对前端来说 500 意味着"后端挂了、要重试"，而真实原因只是少传一个查询参数。
 */
class ErrorHandlingIT extends IntegrationTestBase {

    @Test
    @DisplayName("DELETE /polygons/{id} 漏传 base_version → 422 VALIDATION_ERROR（不是 500）")
    void missingBaseVersionIs422() {
        ResponseEntity<String> r = delete("/api/v1/polygons/11111111-1111-1111-1111-111111111111", login(ADMIN, ADMIN_PWD));
        assertEquals(422, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertEquals("VALIDATION_ERROR", parse(r.getBody()).path("code").asText());
        assertTrue(r.getBody().contains("base_version"), "message 里要点名缺哪个参数：" + r.getBody());
    }

    @Test
    @DisplayName("PATCH /tasks 的 JSON 语法错误 → 422，不是 500")
    void brokenJsonIs422() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "err-broken-json");
        HttpHeaders headers = auth(token);
        HttpEntity<String> entity = new HttpEntity<>("{\"name\": ", headers);
        ResponseEntity<String> r = rest.exchange(url("/api/v1/tasks/" + taskId), HttpMethod.PATCH, entity, String.class);
        assertEquals(422, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertEquals("VALIDATION_ERROR", parse(r.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("路径变量不是 UUID → 422，不是 500")
    void badUuidPathIs422() {
        ResponseEntity<String> r = get("/api/v1/tasks/not-a-uuid", login(ADMIN, ADMIN_PWD));
        assertEquals(422, r.getStatusCode().value(), "错误体：" + r.getBody());
    }

    @Test
    @DisplayName("refresh 传 access token → 401 AUTH_TOKEN_INVALID，不是 422")
    void refreshWithAccessTokenIs401() {
        String token = login(ADMIN, ADMIN_PWD);
        ResponseEntity<String> r = post("/api/v1/auth/refresh", Map.of("refresh_token", token), null);
        assertEquals(401, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertEquals("AUTH_TOKEN_INVALID", parse(r.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("内部回调缺 X-Internal-Token → 403 FORBIDDEN")
    void internalWithoutTokenIs403() {
        ResponseEntity<String> r = post("/internal/infer/11111111-1111-1111-1111-111111111111/done",
                Map.of("status", "succeeded"), null);
        assertEquals(403, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertEquals("FORBIDDEN", parse(r.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("submit 带合法 JSON body → 200；任务未到 reviewing 时是 409 而不是 500")
    void submitHandlesBodyAndState() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "err-submit");

        ResponseEntity<String> early = post("/api/v1/tasks/" + taskId + "/submit", Map.of("comment", "先提交"), token);
        assertEquals(409, early.getStatusCode().value(), "pending 状态提交应 409：" + early.getBody());
        assertEquals("TASK_STATE_INVALID", parse(early.getBody()).path("code").asText());

        forceStatus(taskId, "reviewing");
        ResponseEntity<String> ok = post("/api/v1/tasks/" + taskId + "/submit", Map.of("comment", "请审核"), token);
        assertEquals(200, ok.getStatusCode().value(), "错误体：" + ok.getBody());
        JsonNode body = parse(ok.getBody());
        assertEquals(0, body.path("current_version").asInt(), "submit 不改版本号");
        assertEquals("submit", body.path("last_review").path("action").asText());
    }

    @Test
    @DisplayName("统计：bbox 与 ids 同时传 → 422（不是 500）")
    void statsBboxAndIdsIs422() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "err-stats");
        forceStatus(taskId, "reviewing");
        ResponseEntity<String> r = get("/api/v1/tasks/" + taskId
                + "/stats?bbox=120,30,120.01,30.01&ids=11111111-1111-1111-1111-111111111111", token);
        assertEquals(422, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertEquals("VALIDATION_ERROR", parse(r.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("导出非法 format → 422（状态允许时）")
    void exportBadFormatIs422() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "err-export");
        forceStatus(taskId, "reviewing");
        ResponseEntity<String> r = get("/api/v1/tasks/" + taskId + "/export?format=csv", token);
        assertEquals(422, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertTrue(r.getBody().contains("geojson"), "message 应提示合法取值：" + r.getBody());
    }

    @Test
    @DisplayName("media type 不对（text/plain）→ 422，不是 500")
    void wrongContentTypeIs422() {
        String token = login(ADMIN, ADMIN_PWD);
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.TEXT_PLAIN);
        headers.setBearerAuth(token);
        ResponseEntity<String> r = rest.exchange(url("/api/v1/tasks"), HttpMethod.POST,
                new HttpEntity<>("name=x", headers), String.class);
        assertEquals(422, r.getStatusCode().value(), "错误体：" + r.getBody());
    }

    // ---------------- 预览图的鉴权（2026-12-07 审计发现的越权） ----------------

    @Test
    @DisplayName("预览图没有 token → 401（不能白拿别人的影像）")
    void previewWithoutTokenIs401() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "err-preview-401");
        String imageId = uploadTif(token, taskId).path("uploaded").get(0).path("id").asText();

        ResponseEntity<String> r = get("/api/v1/images/" + imageId + "/preview", null);
        assertEquals(401, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertEquals("AUTH_TOKEN_INVALID", parse(r.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("预览图带自己的 token（query 方式）→ 200 image/png")
    void previewWithOwnTokenIs200() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "err-preview-200");
        String imageId = uploadTif(token, taskId).path("uploaded").get(0).path("id").asText();

        ResponseEntity<byte[]> r = getBytes("/api/v1/images/" + imageId + "/preview?token=" + token, null);
        assertEquals(200, r.getStatusCode().value());
        assertEquals(MediaType.IMAGE_PNG, r.getHeaders().getContentType());
    }

    @Test
    @DisplayName("预览图用别人的 token → 404（不暴露任务存在性）")
    void previewWithOtherUsersTokenIs404() {
        String admin = login(ADMIN, ADMIN_PWD);
        String other = login(SURVEYOR, PWD);
        String taskId = createTask(admin, "err-preview-404");
        String imageId = uploadTif(admin, taskId).path("uploaded").get(0).path("id").asText();

        ResponseEntity<String> r = get("/api/v1/images/" + imageId + "/preview?token=" + other, null);
        assertEquals(404, r.getStatusCode().value(), "错误体：" + r.getBody());
    }

    @Test
    @DisplayName("multipart 结构不正确（边界缺失）→ 422，不是 500")
    void malformedMultipartIs422() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "err-multipart");
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.parseMediaType("multipart/form-data; boundary=nope"));
        headers.setBearerAuth(token);
        ResponseEntity<String> r = rest.exchange(url("/api/v1/tasks/" + taskId + "/images"), HttpMethod.POST,
                new HttpEntity<>("nope", headers), String.class);
        assertEquals(422, r.getStatusCode().value(), "错误体：" + r.getBody());
        assertEquals("VALIDATION_ERROR", parse(r.getBody()).path("code").asText());
    }
}
