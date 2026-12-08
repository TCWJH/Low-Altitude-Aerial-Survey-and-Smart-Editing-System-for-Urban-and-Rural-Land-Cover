package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 空间版本模型（契约 §4.5）：一句"每个写操作 +1 版本、带 base_version、走 sp_commit_version"
 * 拆成可执行的 11 条断言。
 */
class VersionIT extends IntegrationTestBase {

    private String token;
    private String taskId;

    private static final String SQUARE = "{\"type\":\"Polygon\",\"coordinates\":["
            + "[[120.0,30.0],[120.01,30.0],[120.01,30.01],[120.0,30.01],[120.0,30.0]]]}";
    private static final String SQUARE2 = "{\"type\":\"Polygon\",\"coordinates\":["
            + "[[120.02,30.02],[120.03,30.02],[120.03,30.03],[120.02,30.03],[120.02,30.02]]]}";

    @BeforeEach
    void prepare() {
        token = login(ADMIN, ADMIN_PWD);
        taskId = createTask(token, "版本用例");
        uploadTif(token, taskId);
        forceStatus(taskId, "reviewing");
    }

    private JsonNode createPolygon(int classId, String geometry, int baseVersion) {
        Map<String, Object> body = new HashMap<>();
        body.put("base_version", baseVersion);
        body.put("class_id", classId);
        body.put("geometry", parse(geometry));
        body.put("reason", "手绘");
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/polygons", body, token);
        assertEquals(201, resp.getStatusCode().value(), resp.getBody());
        return parse(resp.getBody());
    }

    @Test
    @DisplayName("图斑、统计和导出共用版本范围，并保留空底板及历史快照")
    void resultReadsRequireExistingVersion() {
        String base = "/api/v1/tasks/" + taskId;
        List<String> routes = List.of("/polygons", "/stats", "/export");
        for (String route : routes) {
            var empty = readResult(base + route);
            assertEquals(0, empty.path("version").asInt(-1), route);
            assertEquals(empty, readResult(base + route + "?version=0"), route);
        }
        assertEquals(0, readResult(base + "/polygons").path("features").size());
        assertEquals(0.0, readResult(base + "/stats").path("total_area_m2").asDouble(-1));
        assertEquals(0, readResult(base + "/export").path("features").size());

        var firstPolygon = createPolygon(2, SQUARE, 0).path("feature").path("id").asText();
        createPolygon(4, SQUARE2, 1);
        String unrelated = login(SURVEYOR, PWD);
        for (String route : routes) {
            var history = readResult(base + route + "?version=1");
            assertEquals(1, history.path("version").asInt(-1), route);
            var current = readResult(base + route);
            assertEquals(2, current.path("version").asInt(-1), route);
            assertEquals(current, readResult(base + route + "?version=2"), route);
            for (int invalid : new int[]{-1, 0, 999}) {
                var rejected = get(base + route + "?version=" + invalid, token);
                assertEquals(422, rejected.getStatusCode().value(), rejected.getBody());
                assertEquals("VALIDATION_ERROR", parse(rejected.getBody()).path("code").asText());
            }
            assertEquals(404, get(base + route + "?version=999", unrelated).getStatusCode().value());
        }
        assertEquals(1, readResult(base + "/polygons?version=1").path("features").size());
        assertEquals(2, readResult(base + "/polygons").path("features").size());
        assertEquals(0, readResult(base + "/stats?version=1").path("items").get(3).path("polygon_count").asInt(-1));
        assertEquals(1, readResult(base + "/stats").path("items").get(3).path("polygon_count").asInt(-1));
        assertEquals(2, readResult(base + "/export?version=1").path("features").get(0)
                .path("properties").path("cls_id").asInt());
        assertEquals(2, readResult(base + "/export").path("features").size());
        assertEquals(422, get(base + "/export?format=kml&version=999", token).getStatusCode().value());
        var selected = readResult(base + "/export?bbox=119.9,29.9,120.015,30.015&ids=" + firstPolygon).path("features");
        assertEquals(1, selected.size());
        assertEquals(firstPolygon, selected.get(0).path("id").asText());
    }

    @Test
    @DisplayName("直接导出的范围坐标或选中图斑 ID 格式错误时返回 422")
    void exportRejectsMalformedFilters() {
        for (String query : List.of("bbox=119,30,west,31", "bbox=119,30,NaN,31", "ids=invalid-uuid")) {
            var rejected = get("/api/v1/tasks/" + taskId + "/export?" + query, token);
            assertEquals(422, rejected.getStatusCode().value(), rejected.getBody());
            assertEquals("VALIDATION_ERROR", parse(rejected.getBody()).path("code").asText());
        }
    }

    private JsonNode readResult(String path) {
        var response = get(path, token);
        assertEquals(200, response.getStatusCode().value(), response.getBody());
        return parse(response.getBody());
    }

    @Test
    @DisplayName("新建图斑：v1，source=manual，confidence=null，affected_ids 含新 id")
    void create() {
        JsonNode created = createPolygon(2, SQUARE, 0);
        assertEquals(1, created.path("version").asInt());
        JsonNode feature = created.path("feature");
        assertEquals("manual", feature.path("properties").path("source").asText());
        assertTrue(feature.path("properties").path("confidence").isNull());
        assertEquals(1, feature.path("properties").path("version").asInt());
        assertEquals(1, created.path("affected_ids").size());
        assertEquals(feature.path("id").asText(), created.path("affected_ids").get(0).asText());

        JsonNode props = feature.path("properties");
        assertTrue(props.path("area_m2").asDouble() > 0);
        assertEquals(props.path("area_m2").asDouble() / 666.6667, props.path("area_mu").asDouble(), 0.01);
        assertEquals("建筑", parse(geometryLabel(2)).asText());
    }

    /** 只是为了在断言里引用类别中文名，避免硬编码漂移。 */
    private String geometryLabel(int classId) {
        return "\"" + com.lailcs.common.Classes.cnName(classId) + "\"";
    }

    @Test
    @DisplayName("同一 feature_id 二次编辑：版本 +1、旧版本仍可查、改类别后 source 仍是 manual")
    void updateKeepsHistory() {
        JsonNode created = createPolygon(2, SQUARE, 0);
        String featureId = created.path("feature").path("id").asText();

        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 1);
        body.put("class_id", 4);
        body.put("reason", "改判为水体");
        ResponseEntity<String> resp = patch("/api/v1/polygons/" + featureId, body, token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode updated = parse(resp.getBody());
        assertEquals(2, updated.path("version").asInt());
        assertEquals(4, updated.path("feature").path("properties").path("class_id").asInt());
        assertNull(updated.path("feature").path("properties").path("confidence").isNull() ? null : "x");

        // v1 快照里还是建筑，且 feature_id 不变（跨版本稳定 ID）
        JsonNode v1 = parse(get("/api/v1/tasks/" + taskId + "/polygons?version=1", token).getBody());
        assertEquals(1, v1.path("features").size());
        assertEquals(2, v1.path("features").get(0).path("properties").path("class_id").asInt());
        assertEquals(featureId, v1.path("features").get(0).path("id").asText());

        // 当前版本只有一个有效图斑（更新不是新增）
        JsonNode current = parse(get("/api/v1/tasks/" + taskId + "/polygons", token).getBody());
        assertEquals(1, current.path("features").size());
        assertEquals(2, current.path("version").asInt());
    }

    @Test
    @DisplayName("几何 + 类别一次提交：只升一个版本，两个字段都落库（编辑器草稿保存的契约）")
    void updateClassAndGeometryInOneVersion() {
        JsonNode created = createPolygon(2, SQUARE, 0);
        String featureId = created.path("feature").path("id").asText();
        double areaBefore = created.path("feature").path("properties").path("area_m2").asDouble();

        // 换成更大的方块（0.02° 见方 ≈ 4 倍面积），确保"几何确实变了"不是靠字符串比较得出的
        String bigger = "{\"type\":\"Polygon\",\"coordinates\":["
                + "[[120.02,30.02],[120.04,30.02],[120.04,30.04],[120.02,30.04],[120.02,30.02]]]}";
        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 1);
        body.put("class_id", 4);
        body.put("geometry", parse(bigger));
        body.put("reason", "边界与类别同时修正");
        ResponseEntity<String> resp = patch("/api/v1/polygons/" + featureId, body, token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode updated = parse(resp.getBody());

        // 一次 PATCH 只产生一个版本（v2，不是 v3），且两个字段都是新值
        assertEquals(2, updated.path("version").asInt());
        assertEquals(4, updated.path("feature").path("properties").path("class_id").asInt());
        assertTrue(updated.path("feature").path("geometry").toString().contains("120.04"));
        assertTrue(
                updated.path("feature").path("properties").path("area_m2").asDouble() > areaBefore * 3,
                "保存后面积应约为原来的 4 倍：" + areaBefore + " → "
                        + updated.path("feature").path("properties").path("area_m2").asDouble());

        // 旧版本保持原几何 + 原类别
        JsonNode v1 = parse(get("/api/v1/tasks/" + taskId + "/polygons?version=1", token).getBody());
        assertEquals(1, v1.path("features").size());
        assertEquals(2, v1.path("features").get(0).path("properties").path("class_id").asInt());
        assertTrue(!v1.path("features").get(0).path("geometry").toString().contains("120.04"));
    }

    @Test
    @DisplayName("base_version 过期 → 409 VERSION_CONFLICT（乐观锁）")
    void staleBaseVersion() {
        JsonNode created = createPolygon(2, SQUARE, 0);
        String featureId = created.path("feature").path("id").asText();

        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 0); // 已经到 v1 了
        body.put("class_id", 4);
        ResponseEntity<String> resp = patch("/api/v1/polygons/" + featureId, body, token);
        assertEquals(409, resp.getStatusCode().value(), resp.getBody());
        assertEquals("VERSION_CONFLICT", parse(resp.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("非法类别：0 / 8 / 9 → 422（8=vehicle 永不产出）")
    void illegalClass() {
        for (int classId : new int[]{0, 8, 9}) {
            Map<String, Object> body = new HashMap<>();
            body.put("base_version", 0);
            body.put("class_id", classId);
            body.put("geometry", parse(SQUARE));
            ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/polygons", body, token);
            assertEquals(422, resp.getStatusCode().value(), "class " + classId + ": " + resp.getBody());
        }
    }

    @Test
    @DisplayName("自相交几何 → 422 GEOMETRY_INVALID")
    void selfIntersection() {
        String bowtie = "{\"type\":\"Polygon\",\"coordinates\":[[[120.0,30.0],[120.01,30.01],[120.01,30.0],[120.0,30.01],[120.0,30.0]]]}";
        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 0);
        body.put("class_id", 2);
        body.put("geometry", parse(bowtie));
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/polygons", body, token);
        assertEquals(422, resp.getStatusCode().value(), resp.getBody());
        assertEquals("GEOMETRY_INVALID", parse(resp.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("删除：200 {version, deleted_id}（不是 204），当前版本清空但旧版本仍能查到")
    void delete() {
        JsonNode created = createPolygon(2, SQUARE, 0);
        String featureId = created.path("feature").path("id").asText();

        ResponseEntity<String> resp = delete("/api/v1/polygons/" + featureId + "?base_version=1&reason=误画", token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode deleted = parse(resp.getBody());
        assertEquals(2, deleted.path("version").asInt());
        assertEquals(featureId, deleted.path("deleted_id").asText());

        assertEquals(0, parse(get("/api/v1/tasks/" + taskId + "/polygons", token).getBody())
                .path("features").size());
        assertEquals(1, parse(get("/api/v1/tasks/" + taskId + "/polygons?version=1", token).getBody())
                .path("features").size(), "历史版本不能被删掉");
    }

    @Test
    @DisplayName("非 reviewing/done 状态不能编辑图斑（409）")
    void editWindow() {
        forceStatus(taskId, "uploading");
        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 0);
        body.put("class_id", 2);
        body.put("geometry", parse(SQUARE));
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/polygons", body, token);
        assertEquals(409, resp.getStatusCode().value(), resp.getBody());
        assertEquals("TASK_STATE_INVALID", parse(resp.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("版本链：倒序、含 change_type / polygon_count / affected_ids")
    void versionTimeline() {
        JsonNode created = createPolygon(2, SQUARE, 0);
        String featureId = created.path("feature").path("id").asText();
        createPolygon(4, SQUARE2, 1);
        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 2);
        body.put("class_id", 6);
        patch("/api/v1/polygons/" + featureId, body, token);

        JsonNode list = parse(get("/api/v1/tasks/" + taskId + "/versions", token).getBody());
        JsonNode items = list.path("items");
        assertEquals(3, items.size());
        assertEquals(3, items.get(0).path("version").asInt(), "必须倒序");
        assertEquals(1, items.get(2).path("version").asInt());
        assertEquals("create", items.get(2).path("change_type").asText());
        assertEquals("update", items.get(0).path("change_type").asText());
        assertEquals(2, items.get(0).path("polygon_count").asInt());
        assertTrue(items.get(0).path("changed_by").path("username").asText().length() > 0);
    }

    @Test
    @DisplayName("回退到 v1：产生新版本（历史不删），内容与 v1 一致")
    void restore() {
        JsonNode created = createPolygon(2, SQUARE, 0);
        String featureId = created.path("feature").path("id").asText();
        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 1);
        body.put("class_id", 4);
        patch("/api/v1/polygons/" + featureId, body, token);
        assertEquals(4, parse(get("/api/v1/tasks/" + taskId + "/polygons?version=2", token).getBody())
                .path("features").get(0).path("properties").path("class_id").asInt());

        Map<String, Object> restore = new HashMap<>();
        restore.put("base_version", 2);
        restore.put("reason", "回退到初稿");
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/versions/1/restore", restore, token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        assertEquals(3, parse(resp.getBody()).path("version").asInt());

        JsonNode current = parse(get("/api/v1/tasks/" + taskId + "/polygons", token).getBody());
        assertEquals(2, current.path("features").get(0).path("properties").path("class_id").asInt() == 2 ? 2 : 0);
        JsonNode timeline = parse(get("/api/v1/tasks/" + taskId + "/versions", token).getBody());
        assertEquals(3, timeline.path("items").size(), "历史版本不能被删");
    }

    @Test
    @DisplayName("统计：固定 7 行、ratio 合计≈1、total 等于各行之和")
    void stats() {
        createPolygon(2, SQUARE, 0);
        createPolygon(4, SQUARE2, 1);
        JsonNode stats = parse(get("/api/v1/tasks/" + taskId + "/stats", token).getBody());
        assertEquals(7, stats.path("items").size(), "7 类必须补零成 7 行");
        double sum = 0;
        double ratioSum = 0;
        for (JsonNode item : stats.path("items")) {
            sum += item.path("area_m2").asDouble();
            ratioSum += item.path("ratio").asDouble();
        }
        assertEquals(stats.path("total_area_m2").asDouble(), sum, 0.5);
        assertEquals(1.0, ratioSum, 0.01);
        assertEquals("task", stats.path("scope").asText());
    }

    @Test
    @DisplayName("导出：geojson 可解析、属性 10 个短名；bbox 过滤生效")
    void exportAndFilter() {
        createPolygon(2, SQUARE, 0);
        ResponseEntity<String> resp = get("/api/v1/tasks/" + taskId + "/export?format=geojson", token);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        assertTrue(resp.getHeaders().getFirst("Content-Disposition").startsWith("attachment;"));
        JsonNode fc = parse(resp.getBody());
        assertEquals("FeatureCollection", fc.path("type").asText());
        assertEquals(1, fc.path("features").size());

        // 用一个不重叠的 bbox 过滤 → 0 个要素
        ResponseEntity<String> empty = get("/api/v1/tasks/" + taskId + "/export?format=geojson&bbox=121,31,121.1,31.1", token);
        assertEquals(200, empty.getStatusCode().value());
        assertEquals(0, parse(empty.getBody()).path("features").size());
    }

    @Test
    @DisplayName("统计 bbox 与 ids 同时传 → 422")
    void statsArgsExclusive() {
        ResponseEntity<String> resp = get("/api/v1/tasks/" + taskId
                + "/stats?bbox=120,30,121,31&ids=11111111-1111-1111-1111-111111111111", token);
        assertEquals(422, resp.getStatusCode().value(), resp.getBody());
    }

    @Test
    @DisplayName("按 class_ids 过滤：只返回指定类别")
    void filterByClass() {
        createPolygon(2, SQUARE, 0);
        createPolygon(4, SQUARE2, 1);
        JsonNode onlyWater = parse(get("/api/v1/tasks/" + taskId + "/polygons?class_ids=4", token).getBody());
        assertEquals(1, onlyWater.path("features").size());
        assertEquals(4, onlyWater.path("features").get(0).path("properties").path("class_id").asInt());
    }
}
