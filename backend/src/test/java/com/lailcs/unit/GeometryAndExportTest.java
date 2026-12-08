package com.lailcs.unit;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.repo.PolygonRepository.FeatureRow;
import com.lailcs.service.ExportService;
import com.lailcs.service.PolygonService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.locationtech.jts.geom.Geometry;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 几何校验 + 导出工具（GeoJSON / Shapefile / KML 的属性与文件名）。
 *
 * <p>GeoJSON 输入一律写 [经度, 纬度]；这里专门测"经纬度写反"会被拦下，
 * 因为前端 Leaflet 是 [lat, lng]，这是本项目最容易出、且最难从现象上看出来的错。
 */
class GeometryAndExportTest {

    private final ObjectMapper json = new ObjectMapper();
    /** validate() 不碰仓储，传 null 即可（保持单测无容器、无 DB）。 */
    private final PolygonService polygons = new PolygonService(null, null, new AppProperties(), json);
    private final ExportService exports = new ExportService(json);

    private JsonNode geo(String body) {
        try {
            return json.readTree(body);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static final String SQUARE = """
            {"type":"Polygon","coordinates":[[[120.0,30.0],[120.01,30.0],[120.01,30.01],[120.0,30.01],[120.0,30.0]]]}
            """;

    @Test
    @DisplayName("普通 Polygon 会被统一成 MultiPolygon（DB 列类型是 MultiPolygon）")
    void polygonBecomesMulti() {
        Geometry g = polygons.validate(geo(SQUARE));
        assertEquals("MultiPolygon", g.getGeometryType());
        assertEquals(1, g.getNumGeometries());
        assertTrue(g.isValid());
    }

    @Test
    @DisplayName("MultiPolygon 原样通过")
    void multiStaysMulti() {
        String multi = """
                {"type":"MultiPolygon","coordinates":[[[[120.0,30.0],[120.01,30.0],[120.01,30.01],[120.0,30.0]]]]}
                """;
        assertEquals("MultiPolygon", polygons.validate(geo(multi)).getGeometryType());
    }

    @Test
    @DisplayName("非面要素（Point/LineString）→ 422 VALIDATION_ERROR")
    void nonAreaRejected() {
        ApiException e = assertThrows(ApiException.class,
                () -> polygons.validate(geo("{\"type\":\"Point\",\"coordinates\":[120,30]}")));
        assertEquals(422, e.getStatus());
    }

    @Test
    @DisplayName("自相交（蝴蝶结）→ 422 GEOMETRY_INVALID")
    void selfIntersectionRejected() {
        String bowtie = """
                {"type":"Polygon","coordinates":[[[120.0,30.0],[120.01,30.01],[120.01,30.0],[120.0,30.01],[120.0,30.0]]]}
                """;
        ApiException e = assertThrows(ApiException.class, () -> polygons.validate(geo(bowtie)));
        assertEquals(422, e.getStatus());
        assertEquals("GEOMETRY_INVALID", e.getCode());
    }

    @Test
    @DisplayName("经纬度写反（纬度 120）→ 422，提示 [经度, 纬度]")
    void swappedLatLngRejected() {
        String swapped = """
                {"type":"Polygon","coordinates":[[[30.0,120.0],[30.01,120.0],[30.01,120.01],[30.0,120.01],[30.0,120.0]]]}
                """;
        ApiException e = assertThrows(ApiException.class, () -> polygons.validate(geo(swapped)));
        assertEquals(422, e.getStatus());
        assertTrue(e.getMessage().contains("经度"), e.getMessage());
    }

    @Test
    @DisplayName("零面积几何（所有点共线）→ 422")
    void zeroAreaRejected() {
        String line = """
                {"type":"Polygon","coordinates":[[[120.0,30.0],[120.01,30.0],[120.02,30.0],[120.0,30.0]]]}
                """;
        ApiException e = assertThrows(ApiException.class, () -> polygons.validate(geo(line)));
        assertEquals(422, e.getStatus());
    }

    @Test
    @DisplayName("geometry 为 null → 422")
    void nullRejected() {
        assertThrows(ApiException.class, () -> polygons.validate(null));
    }

    // ---------------- 导出 ----------------

    private FeatureRow row(int classId, String wktGeomJson) {
        return new FeatureRow(UUID.randomUUID(), classId, 0.93, "manual", 171128.53,
                2, "manual edit", OffsetDateTime.now(), null, null, wktGeomJson);
    }

    @Test
    @DisplayName("GeoJSON：类型为 FeatureCollection，属性用 10 个短名")
    void geojsonShape() throws Exception {
        FeatureRow r = row(2, "{\"type\":\"MultiPolygon\",\"coordinates\":[[[[120.0,30.0],[120.01,30.0],[120.01,30.01],[120.0,30.0]]]]}");
        var result = exports.export("geojson", "B1", 2, List.of(r), "EPSG:4326");
        assertEquals("application/geo+json", result.mediaType());
        assertTrue(result.filename().endsWith("_v2.geojson"), result.filename());
        JsonNode root = json.readTree(result.body());
        assertEquals("FeatureCollection", root.path("type").asText());
        JsonNode props = root.path("features").get(0).path("properties");
        for (String field : new String[]{"poly_id", "cls_id", "cls_name", "conf", "source",
                "area_m2", "area_mu", "version", "mod_by", "mod_at"}) {
            assertTrue(props.has(field), "缺属性 " + field);
        }
        assertEquals(2, props.path("cls_id").asInt());
        assertEquals("建筑", props.path("cls_name").asText());
        assertEquals(120.0, root.path("features").get(0).path("geometry").path("coordinates")
                .get(0).get(0).get(0).get(0).asDouble());

        ApiException e = assertThrows(ApiException.class,
                () -> exports.export("geojson", "B1", 2, List.of(r), "EPSG:4526"));
        assertEquals(422, e.getStatus());
        assertTrue(e.getMessage().contains("EPSG:4326") && e.getMessage().contains("Shapefile"));
    }

    @Test
    @DisplayName("KML：中文类名 + ExtendedData；EPSG:4526 → 422")
    void kmlShapeAndCrsGuard() {
        FeatureRow r = row(4, "{\"type\":\"MultiPolygon\",\"coordinates\":[[[[120.0,30.0],[120.01,30.0],[120.01,30.01],[120.0,30.0]]]]}");
        var result = exports.export("kml", "B1", 1, List.of(r), "EPSG:4326");
        String kml = new String(result.body(), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(kml.contains("<Placemark>"), "缺 Placemark");
        assertTrue(kml.contains("水体"), "KML 名称必须是中文类名");
        assertTrue(kml.contains("<ExtendedData>"), "缺 ExtendedData");
        assertTrue(kml.contains("water") || kml.contains("cls_id"));

        ApiException e = assertThrows(ApiException.class,
                () -> exports.export("kml", "B1", 1, List.of(r), "EPSG:4526"));
        assertEquals(422, e.getStatus());
    }

    @Test
    void kmlPreservesSeparatePartsAndHoles() throws Exception {
        String geometry = """
                {"type":"MultiPolygon","coordinates":[
                  [[[117,30],[117.1,30],[117.1,30.1],[117,30.1],[117,30]],
                   [[117.01,30.01],[117.01,30.02],[117.02,30.02],[117.02,30.01],[117.01,30.01]]],
                  [[[117.3,30],[117.4,30],[117.4,30.1],[117.3,30]]]]}
                """;
        var file = exports.export("kml", "复合地块", 2, List.of(row(7, geometry)), "EPSG:4326");
        var doc = javax.xml.parsers.DocumentBuilderFactory.newInstance().newDocumentBuilder()
                .parse(new java.io.ByteArrayInputStream(file.body()));
        var parts = (org.w3c.dom.Element) doc.getElementsByTagName("MultiGeometry").item(0);
        assertEquals(2, parts.getElementsByTagName("Polygon").getLength());
        assertEquals(2, parts.getElementsByTagName("outerBoundaryIs").getLength());
        assertEquals(1, parts.getElementsByTagName("innerBoundaryIs").getLength());
        var rings = parts.getElementsByTagName("coordinates");
        for (int i = 0; i < rings.getLength(); i++) {
            String[] points = rings.item(i).getTextContent().trim().split("\\s+");
            assertEquals(points[0], points[points.length - 1]);
        }
    }

    @Test
    @DisplayName("Shapefile：zip 内含 .shp/.shx/.dbf/.prj/.cpg，且 .cpg 是 UTF-8")
    void shapefileZip() throws Exception {
        FeatureRow r = row(3, "{\"type\":\"MultiPolygon\",\"coordinates\":[[[[120.0,30.0],[120.01,30.0],[120.01,30.01],[120.0,30.0]]]]}");
        var result = exports.export("shapefile", "B1", 1, List.of(r), "EPSG:4326");
        assertEquals("application/zip", result.mediaType());
        var entries = zipEntries(result.body());
        for (String suffix : new String[]{".shp", ".shx", ".dbf", ".prj", ".cpg"}) {
            assertTrue(entries.containsKey("export" + suffix), "zip 缺 " + suffix + " -> " + entries.keySet());
        }
        assertEquals("UTF-8", new String(entries.get("export.cpg"), java.nio.charset.StandardCharsets.UTF_8));
        String wkt = new String(entries.get("export.prj"), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(wkt.contains("\"4326\""), wkt);
        assertEquals(120.0, shapefileBounds(entries.get("export.shp")).getDouble(36), 0.000001);
    }

    @Test
    @DisplayName("EPSG:4526 Shapefile：投影声明与米制坐标一致")
    void shapefileUsesRequestedProjection() throws Exception {
        FeatureRow r = row(3, SQUARE.replace("120.", "114."));
        var result = exports.export("shapefile", "B1", 1, List.of(r), "EPSG:4526");
        assertEquals("application/zip", result.mediaType());
        var entries = zipEntries(result.body());
        String wkt = new String(entries.get("export.prj"), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(wkt.startsWith("PROJCS[") && wkt.contains("\"4526\""), wkt);
        var bounds = shapefileBounds(entries.get("export.shp"));
        assertEquals(38_500_000.0, bounds.getDouble(36), 0.01);
        assertEquals(3_320_113.4, bounds.getDouble(44), 1.0);
    }

    private java.util.Map<String, byte[]> zipEntries(byte[] body) throws java.io.IOException {
        var entries = new java.util.HashMap<String, byte[]>();
        try (var zin = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(body))) {
            java.util.zip.ZipEntry entry;
            while ((entry = zin.getNextEntry()) != null) {
                entries.put(entry.getName(), zin.readAllBytes());
            }
        }
        return entries;
    }

    private java.nio.ByteBuffer shapefileBounds(byte[] body) {
        // SHP 文件头从第 36 字节起依次存储 Xmin、Ymin、Xmax 和 Ymax。
        return java.nio.ByteBuffer.wrap(body).order(java.nio.ByteOrder.LITTLE_ENDIAN);
    }

    @Test
    @DisplayName("Content-Disposition：ASCII 兜底 + RFC 5987 的 UTF-8 文件名")
    void contentDisposition() {
        String cd = ExportService.contentDisposition("测试任务_v2.geojson");
        assertTrue(cd.startsWith("attachment;"), cd);
        assertTrue(cd.contains("filename*=UTF-8''"), cd);
        assertTrue(cd.contains("%20") || cd.contains("_v2"), cd);
    }

    @Test
    @DisplayName("未知格式 → 422，不 500")
    void unknownFormat() {
        ApiException e = assertThrows(ApiException.class,
                () -> exports.export("dwg", "B1", 1, List.of(), "EPSG:4326"));
        assertEquals(422, e.getStatus());
        assertEquals("VALIDATION_ERROR", e.getCode());
    }
}
