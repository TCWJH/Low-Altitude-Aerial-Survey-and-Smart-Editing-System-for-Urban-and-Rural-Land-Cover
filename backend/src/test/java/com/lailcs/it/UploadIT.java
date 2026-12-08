package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;

import java.nio.charset.StandardCharsets;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 影像上传/预览/删除（契约 §4.3）与两处最易错的字段计算。 */
class UploadIT extends IntegrationTestBase {

    @Test
    @DisplayName("上传 GeoTIFF：201 {uploaded,failed}，元数据齐全（patches_count=ceil(W/1024)*ceil(H/1024)）")
    void uploadOk() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "上传用例");
        JsonNode result = uploadTif(token, taskId);

        assertTrue(result.path("failed").isEmpty(), "不应有失败项: " + result);
        JsonNode image = result.path("uploaded").get(0);
        assertEquals("terrain.tif", image.path("filename").asText());
        assertEquals(2048, image.path("width").asInt());
        assertEquals(1536, image.path("height").asInt());
        // ceil(2048/1024) * ceil(1536/1024) = 2 * 2 = 4
        assertEquals(4, image.path("patches_count").asInt());
        assertEquals(30.0, image.path("resolution_m").asDouble(), 1e-6);
        assertTrue(image.path("crs").asText().contains("32650"), image.path("crs").asText());
        assertEquals(4, image.path("bbox").size());
        assertTrue(image.path("size_bytes").asLong() > 1024 * 1024);
        assertTrue(image.path("preview_url").asText().endsWith("/preview"));
        // 上传后任务自动 pending → uploading
        assertEquals("uploading", taskOf(token, taskId).path("status").asText());
    }

    @Test
    @DisplayName("预览返回 image/png（前端要叠加到 Leaflet ImageOverlay，必须是重投影后的图片）")
    void preview() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "预览用例");
        String imageId = uploadTif(token, taskId).path("uploaded").get(0).path("id").asText();

        ResponseEntity<byte[]> resp = rest.exchange(url("/api/v1/images/" + imageId + "/preview"),
                HttpMethod.GET, new HttpEntity<>(auth(token)), byte[].class);
        assertEquals(200, resp.getStatusCode().value());
        assertEquals(MediaType.IMAGE_PNG, resp.getHeaders().getContentType());
        byte[] png = resp.getBody();
        assertTrue(png != null && png.length > 1000, "预览图太小");
        // PNG magic
        assertEquals((byte) 0x89, png[0]);
        assertEquals('P', png[1]);
    }

    @Test
    @DisplayName("预览支持 ?token= 查询参数（浏览器 <img> 带不了 Authorization 头）")
    void previewWithQueryToken() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "预览query");
        String imageId = uploadTif(token, taskId).path("uploaded").get(0).path("id").asText();
        ResponseEntity<byte[]> resp = rest.getForEntity(
                url("/api/v1/images/" + imageId + "/preview?token=" + token), byte[].class);
        assertEquals(200, resp.getStatusCode().value(), "?token= 必须可用");
    }

    @Test
    @DisplayName("列影像：{items:[...]}，字段与上传返回一致")
    void listImages() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "列表用例");
        uploadTif(token, taskId);
        JsonNode body = parse(get("/api/v1/tasks/" + taskId + "/images", token).getBody());
        assertEquals(1, body.path("items").size());
        assertTrue(body.path("items").get(0).has("captured_at"));
    }

    @Test
    @DisplayName("非 TIFF 文件进 failed[] 而不是整批 400（契约要求部分成功）")
    void partialFailure() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "坏文件");
        HttpHeaders headers = auth(token);
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);
        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        form.add("files", new ByteArrayResource("not a tiff".getBytes(StandardCharsets.UTF_8)) {
            @Override
            public String getFilename() {
                return "notes.txt";
            }
        });
        ResponseEntity<String> resp = rest.exchange(url("/api/v1/tasks/" + taskId + "/images"),
                HttpMethod.POST, new HttpEntity<>(form, headers), String.class);
        assertEquals(201, resp.getStatusCode().value(), "整体仍是 201: " + resp.getBody());
        JsonNode body = parse(resp.getBody());
        assertTrue(body.path("uploaded").isEmpty());
        assertEquals(1, body.path("failed").size());
        assertEquals("IMAGE_FORMAT_INVALID", body.path("failed").get(0).path("code").asText());
        assertEquals("notes.txt", body.path("failed").get(0).path("filename").asText());
    }

    @Test
    @DisplayName("删影像：204，删到 0 张任务回到 pending、bbox 清空")
    void deleteImageResetsTask() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "删影像");
        String imageId = uploadTif(token, taskId).path("uploaded").get(0).path("id").asText();
        assertEquals("uploading", taskOf(token, taskId).path("status").asText());

        Path source = Path.of(jdbc.queryForObject("SELECT file_path FROM images WHERE id = ?::uuid",
                String.class, imageId));
        assertTrue(Files.isRegularFile(source), "上传后的源影像应实际存在");
        assertEquals(204, delete("/api/v1/images/" + imageId, token).getStatusCode().value());
        assertFalse(Files.exists(source), "删除影像应释放 Windows 文件句柄并删除源影像");
        JsonNode task = taskOf(token, taskId);
        assertEquals("pending", task.path("status").asText(), "删光影像要能重新上传");
        assertEquals(0, task.path("image_count").asInt());
        assertTrue(task.path("bbox").isNull(), "没有影像时 bbox 必须是 null");
    }

    @Test
    @DisplayName("没上传影像就启动推理 → 409 TASK_STATE_INVALID")
    void inferWithoutImage() {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "空任务推理");
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/infer", java.util.Map.of(), token);
        assertEquals(409, resp.getStatusCode().value(), resp.getBody());
        assertEquals("TASK_STATE_INVALID", parse(resp.getBody()).path("code").asText());
        assertFalse(resp.getBody().contains("NullPointer"));
    }
}
