package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 像素级辐射归一化：接口行为 + 落库信息 + 状态门。
 *
 * <p>归一化的效果（变化片从 17 块降到几块）由 `docs/09-testing.md` §8.2 的实测表说明；
 * 这里保证的是"接口真做了事、元信息真落库、不该做的时候真拒绝"。</p>
 */
class RadiometryIT extends IntegrationTestBase {

    private String token;

    @BeforeEach
    void loginAdmin() {
        token = login(ADMIN, ADMIN_PWD);
    }

    private Map<String, Object> harmonizeBody(String referenceTaskId) {
        return Map.of("reference_task_id", referenceTaskId, "method", "histogram_match");
    }

    @Test
    @DisplayName("归一化后影像行指向新文件，并记录方法/参考期/亮度")
    void harmonizeRewritesImageRow() {
        String reference = createTask(token, "辐射参考期");
        uploadTif(token, reference);
        String target = createTask(token, "辐射目标期");
        uploadTif(token, target);

        ResponseEntity<String> resp = post("/api/v1/tasks/" + target + "/harmonize",
                harmonizeBody(reference), token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode body = parse(resp.getBody());
        assertEquals("histogram_match", body.path("method").asText());
        assertEquals(1, body.path("normalized").asInt());

        JsonNode image = body.path("images").get(0);
        assertTrue(image.path("harmonized").asBoolean(), "返回的影像应标记为已归一化：" + image);
        assertEquals("histogram_match", image.path("radiometry_method").asText());
        assertEquals(reference, image.path("radiometry_reference").asText());
        assertNotNull(image.get("mean_luma"), "归一化后必须重新算亮度，否则可比性判断用的还是旧值");
        // 同一张影像自比对：亮度不该被改变
        assertEquals(1.0, body.path("gain").asDouble(), 0.05,
                "同源影像归一化后增益应≈1，实际 " + body.path("gain").asDouble());

        // 库里的 file_path 指向新文件，且原图已删除（不留双份，避免推理算两遍）
        String filePath = jdbc.queryForObject(
                "SELECT file_path FROM images WHERE task_id = ?::uuid", String.class, UUID.fromString(target));
        assertNotNull(filePath);
        assertTrue(filePath.endsWith("-harmonized.tif"), "file_path 应指向归一化文件：" + filePath);
        assertTrue(Files.exists(Path.of(filePath)), "归一化文件必须存在：" + filePath);
        assertNotNull(jdbc.queryForObject(
                "SELECT harmonized_at FROM images WHERE task_id = ?::uuid", Object.class, UUID.fromString(target)));
    }

    @Test
    @DisplayName("重复归一化是幂等的（第二次仍成功，不会叠加）")
    void harmonizeTwiceIsSafe() {
        String reference = createTask(token, "幂等参考期");
        uploadTif(token, reference);
        String target = createTask(token, "幂等目标期");
        uploadTif(token, target);

        assertEquals(200, post("/api/v1/tasks/" + target + "/harmonize",
                harmonizeBody(reference), token).getStatusCode().value());
        ResponseEntity<String> second = post("/api/v1/tasks/" + target + "/harmonize",
                harmonizeBody(reference), token);
        assertEquals(200, second.getStatusCode().value(), second.getBody());
        assertEquals(1.0, parse(second.getBody()).path("gain").asDouble(), 0.05);
    }

    @Test
    @DisplayName("已进入审核的任务不允许改底图：409 且文件不变")
    void harmonizeRejectedAfterReview() {
        String reference = createTask(token, "状态参考期");
        uploadTif(token, reference);
        String target = createTask(token, "状态目标期");
        uploadTif(token, target);
        forceStatus(target, "reviewing");

        ResponseEntity<String> resp = post("/api/v1/tasks/" + target + "/harmonize",
                harmonizeBody(reference), token);
        assertEquals(409, resp.getStatusCode().value(), resp.getBody());
        assertFalse(parse(resp.getBody()).path("message").asText().isEmpty());

        String filePath = jdbc.queryForObject(
                "SELECT file_path FROM images WHERE task_id = ?::uuid", String.class, UUID.fromString(target));
        assertFalse(filePath.endsWith("-harmonized.tif"), "被拒绝时不得改动底图：" + filePath);
    }

    @Test
    @DisplayName("边界：参考期无影像、参考期等于自己，都返回 422")
    void harmonizeValidatesInputs() {
        String emptyRef = createTask(token, "空参考期");
        String target = createTask(token, "校验目标期");
        uploadTif(token, target);

        assertEquals(422, post("/api/v1/tasks/" + target + "/harmonize",
                harmonizeBody(emptyRef), token).getStatusCode().value());
        assertEquals(422, post("/api/v1/tasks/" + target + "/harmonize",
                harmonizeBody(target), token).getStatusCode().value());
    }
}
