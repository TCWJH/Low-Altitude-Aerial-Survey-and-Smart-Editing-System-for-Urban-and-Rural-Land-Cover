package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 变化"双证据"的影像一侧：同一块变化片，两期像元到底变没变。
 *
 * <p>用同一张影像当两期：分类结果不同（水体→建筑），但像素完全一致，所以
 * {@code image_support} 必须是 0、该片必须被判为 unsupported。这条用例守的是"别把标签抖动
 * 说成真实变化"——反过来说，如果哪天抽样/坐标映射写错了，支持度会莫名其妙地高，这里会红。</p>
 */
class ChangeEvidenceIT extends IntegrationTestBase {

    private static final String SQUARE = "{\"type\":\"Polygon\",\"coordinates\":["
            + "[[117.20,30.90],[117.21,30.90],[117.21,30.91],[117.20,30.91],[117.20,30.90]]]}";

    private String token;

    @BeforeEach
    void login() {
        token = login(ADMIN, ADMIN_PWD);
    }

    private String taskWithPolygon(String name, int classId) {
        String taskId = createTask(token, name);
        uploadTif(token, taskId);
        forceStatus(taskId, "reviewing");
        var body = Map.of(
                "base_version", 0,
                "class_id", classId,
                "geometry", parse(SQUARE),
                "reason", "证据比对用例");
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/polygons", body, token);
        assertEquals(201, resp.getStatusCode().value(), resp.getBody());
        return taskId;
    }

    @Test
    @DisplayName("两期同一张影像：分类变了但像素没变，支持度应为 0 并判 unsupported")
    void identicalImageryIsUnsupported() {
        String baseline = taskWithPolygon("证据基线", 2);
        String comparison = taskWithPolygon("证据对比", 4);

        JsonNode result = getCompare(baseline, comparison);

        JsonNode evidence = result.path("evidence");
        assertEquals("pixel_diff", evidence.path("method").asText(), result.toString());
        assertEquals(0.25, evidence.path("threshold").asDouble(), 0.0001);

        JsonNode patch = result.path("patches").get(0);
        assertTrue(patch.has("image_support"), "每块变化片都必须带影像支持度：" + patch);
        assertEquals(0, patch.path("image_support").asDouble(), 0.05,
                "同一张影像两期对比，支持度必须接近 0，实际 " + patch);
        assertTrue(patch.path("image_support_samples").asInt() >= 20,
                "样本数太少说明抽样点没落到影像内：" + patch);
        assertEquals("unsupported", patch.path("evidence").asText());

        assertEquals(0, evidence.path("supported_patches").asInt());
        assertEquals(1, evidence.path("unsupported_patches").asInt());
        assertTrue(evidence.path("unsupported_area_m2").asDouble() > 0,
                "不支持的变化片面积应计入汇总：" + evidence);
    }

    @Test
    @DisplayName("没有变化片时证据汇总为空，不报错")
    void noPatchesStillReturnsEvidenceNode() {
        String baseline = taskWithPolygon("无变化基线", 2);
        String comparison = taskWithPolygon("无变化对比", 2);

        JsonNode result = getCompare(baseline, comparison);
        assertEquals(0, result.path("patches").size());
        assertEquals("none", result.path("evidence").path("method").asText());
        assertEquals(0, result.path("evidence").path("sampled_patches").asInt());
    }

    private JsonNode getCompare(String baseline, String comparison) {
        String uri = "/api/v1/land-changes?baseline_task_id=" + baseline
                + "&comparison_task_id=" + comparison + "&min_area_m2=1";
        ResponseEntity<String> resp = get(uri, token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        return parse(resp.getBody());
    }
}
