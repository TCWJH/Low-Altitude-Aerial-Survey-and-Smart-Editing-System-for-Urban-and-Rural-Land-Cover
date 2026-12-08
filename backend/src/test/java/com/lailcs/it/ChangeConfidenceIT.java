package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 变化监测的可信度链路：亮度（辐射可比性）+ 置信度折扣。
 *
 * <p>这两件事是"把变化监测从演示功能变成能交付的结论"的关键：
 * 没有它，两期影像只要亮度差一点，模型就会把同一块地判成两个类别，
 * 界面上照样画出"新增建筑 400 亩"，但那只是曝光差异。</p>
 */
class ChangeConfidenceIT extends IntegrationTestBase {

    private static final String SQUARE = "{\"type\":\"Polygon\",\"coordinates\":["
            + "[[117.20,30.90],[117.21,30.90],[117.21,30.91],[117.20,30.91],[117.20,30.90]]]}";

    private String token;

    @BeforeEach
    void loginAdmin() {
        token = login(ADMIN, ADMIN_PWD);
    }

    /** 建一个已就绪（reviewing）的任务，并在同一位置放一个指定类别的图斑。 */
    private String taskWithPolygon(String name, int classId) {
        String taskId = createTask(token, name);
        uploadTif(token, taskId);
        forceStatus(taskId, "reviewing");
        var body = Map.of(
                "base_version", 0,
                "class_id", classId,
                "geometry", parse(SQUARE),
                "reason", "变化监测用例");
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/polygons", body, token);
        assertEquals(201, resp.getStatusCode().value(), resp.getBody());
        return taskId;
    }

    @Test
    @DisplayName("上传影像时算出平均亮度，供双期辐射可比性判断")
    void uploadRecordsMeanLuma() {
        String taskId = createTask(token, "亮度用例");
        uploadTif(token, taskId);

        Double meanLuma = jdbc.queryForObject(
                "SELECT avg(mean_luma) FROM images WHERE task_id = ?::uuid", Double.class,
                java.util.UUID.fromString(taskId));
        assertNotNull(meanLuma, "上传后 images.mean_luma 必须有值，否则变化监测无法判断两期是否可比");
        assertTrue(meanLuma > 0 && meanLuma <= 1.0, "平均亮度应归一化到 (0,1]，实际 " + meanLuma);
    }

    @Test
    @DisplayName("同一影像两期对比：增益比≈1、可比较，且各迁移带置信度")
    void comparisonCarriesConfidenceAndRadiometry() {
        String baseline = taskWithPolygon("变化基线", 2);
        String comparison = taskWithPolygon("变化对比", 4);

        JsonNode result = getCompare(baseline, comparison);

        JsonNode radiometry = result.path("radiometry");
        assertEquals(true, radiometry.path("comparable").asBoolean(), "同一张影像两期，应判定为可比：" + radiometry);
        assertEquals(1.0, radiometry.path("gain_ratio").asDouble(), 0.02, "同源影像增益比应为 1±0.02");
        assertEquals("none", radiometry.path("method").asText());

        JsonNode transitions = result.path("transitions");
        assertTrue(transitions.size() >= 1, "建筑→水体应当被识别为一条类别迁移：" + result);
        JsonNode first = transitions.get(0);
        assertEquals(2, first.path("from_class").asInt());
        assertEquals(4, first.path("to_class").asInt());
        // 手工图斑没有 confidence（人工认定），按 1.0 计
        assertEquals(1.0, first.path("confidence").asDouble(), 0.0001);
        assertEquals(false, first.path("low_confidence").asBoolean());
        assertEquals(1.0, result.path("change_confidence").asDouble(), 0.0001);

        JsonNode patch = result.path("patches").get(0);
        assertEquals(1.0, patch.path("confidence").asDouble(), 0.0001);
        assertEquals(false, patch.path("low_confidence").asBoolean());
    }

    @Test
    @DisplayName("低置信度来源会让变化降级为 low_confidence，并拉低整体 change_confidence")
    void lowConfidenceSourceFlagsChange() {
        String baseline = taskWithPolygon("低信基线", 2);
        String comparison = taskWithPolygon("低信对比", 4);

        // 模拟 AI 在对比期只给了 0.35 置信度（真实链路里来自 softmax 均值）
        jdbc.update("UPDATE polygons SET confidence = 0.35 WHERE task_id = ?::uuid",
                java.util.UUID.fromString(comparison));

        JsonNode result = getCompare(baseline, comparison);
        JsonNode first = result.path("transitions").get(0);
        assertEquals(0.35, first.path("confidence").asDouble(), 0.0001);
        assertTrue(first.path("low_confidence").asBoolean(), "0.35 < 0.5 应标记为低置信度");
        assertEquals(0.35, result.path("change_confidence").asDouble(), 0.0001);

        JsonNode patch = result.path("patches").get(0);
        assertTrue(patch.path("low_confidence").asBoolean(), "变化片也应带上低置信标记，供前端过滤");
    }

    @Test
    @DisplayName("亮度差异过大时给出告警并按 min/max 打折置信度")
    void radiometryMismatchWarnsAndDiscounts() {
        String baseline = taskWithPolygon("亮度基线", 2);
        String comparison = taskWithPolygon("亮度对比", 4);

        // 把对比期亮度改成基线的 0.5 倍：gain_ratio=0.5，超出 0.8–1.25 的可比区间
        jdbc.update("UPDATE images SET mean_luma = 0.32 WHERE task_id = ?::uuid",
                java.util.UUID.fromString(baseline));
        jdbc.update("UPDATE images SET mean_luma = 0.16 WHERE task_id = ?::uuid",
                java.util.UUID.fromString(comparison));

        JsonNode result = getCompare(baseline, comparison);
        JsonNode radiometry = result.path("radiometry");
        assertEquals(0.5, radiometry.path("gain_ratio").asDouble(), 0.001);
        assertEquals(false, radiometry.path("comparable").asBoolean());
        assertEquals("confidence_discount", radiometry.path("method").asText());
        assertEquals(0.5, radiometry.path("discount").asDouble(), 0.001);

        // 原始置信度 1.0 × 折扣 0.5 = 0.5
        assertEquals(0.5, result.path("change_confidence").asDouble(), 0.001);

        boolean warned = false;
        for (JsonNode warning : result.path("warnings")) {
            if (warning.asText().contains("亮度")) {
                warned = true;
            }
        }
        assertTrue(warned, "亮度不可比必须出现在 warnings 里：" + result.path("warnings"));
    }

    private JsonNode getCompare(String baseline, String comparison) {
        String uri = "/api/v1/land-changes?baseline_task_id=" + baseline
                + "&comparison_task_id=" + comparison + "&min_area_m2=1";
        ResponseEntity<String> resp = get(uri, token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode body = parse(resp.getBody());
        return body;
    }
}
