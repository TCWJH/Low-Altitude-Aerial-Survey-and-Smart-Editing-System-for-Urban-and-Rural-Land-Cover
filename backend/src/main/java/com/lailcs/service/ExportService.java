package com.lailcs.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.common.Classes;
import com.lailcs.dto.PolygonDtos.PolygonFeature;
import com.lailcs.repo.PolygonRepository.FeatureRow;
import org.geotools.api.feature.simple.SimpleFeatureType;
import org.geotools.api.referencing.FactoryException;
import org.geotools.api.referencing.crs.CoordinateReferenceSystem;
import org.geotools.api.referencing.operation.MathTransform;
import org.geotools.api.referencing.operation.TransformException;
import org.geotools.data.collection.ListFeatureCollection;
import org.geotools.data.shapefile.ShapefileDataStore;
import org.geotools.data.shapefile.ShapefileDataStoreFactory;
import org.geotools.data.simple.SimpleFeatureCollection;
import org.geotools.data.simple.SimpleFeatureIterator;
import org.geotools.feature.simple.SimpleFeatureTypeBuilder;
import org.geotools.geometry.jts.JTS;
import org.geotools.referencing.CRS;
import org.geotools.referencing.crs.DefaultGeographicCRS;
import org.locationtech.jts.geom.Geometry;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 导出：GeoJSON / Shapefile / KML。
 *
 * <p>属性一律用 10 个短名（契约 §4.7），Shapefile 的字段名还有 10 字符上限，
 * 所以短名是硬要求而不是风格问题；.cpg 必须写 UTF-8，否则 QGIS 里中文属性是乱码。
 * GeoJSON 与 KML 使用 EPSG:4326，经投影的成果使用 Shapefile。
 */
@Service
public class ExportService {

    /** 导出属性短名（契约 §4.7 的固定 10 个）。 */
    private static final String[] FIELDS = {
            "poly_id", "cls_id", "cls_name", "conf", "source",
            "area_m2", "area_mu", "version", "mod_by", "mod_at"
    };

    /** 契约 §4.7：GeoJSON 超过 100MB 自动打包 zip。 */
    private static final long GEOJSON_ZIP_THRESHOLD = 100L * 1024 * 1024;

    private final ObjectMapper json;

    public ExportService(ObjectMapper json) {
        this.json = json;
    }

    public record ExportResult(byte[] body, String filename, String mediaType) {
    }

    /** RFC 5987：中文文件名必须同时给 filename 与 filename*。 */
    public static String contentDisposition(String filename) {
        String encoded = java.net.URLEncoder.encode(filename, StandardCharsets.UTF_8).replace("+", "%20");
        String ascii = filename.replaceAll("[^\\x20-\\x7E]", "_");
        return "attachment; filename=\"" + ascii + "\"; filename*=UTF-8''" + encoded;
    }

    public ExportResult export(String format, String taskName, int version, List<FeatureRow> rows, String crs) {
        String safeName = taskName == null || taskName.isBlank() ? "export" : taskName;
        switch (format) {
            case "geojson" -> {
                requireWgs84("GeoJSON", crs);
                byte[] body = geojson(rows, version).getBytes(StandardCharsets.UTF_8);
                // 契约 §4.7：单个 GeoJSON 超过 100MB 时打成 zip，避免浏览器/Leaflet 直接吃下几百兆
                if (body.length > GEOJSON_ZIP_THRESHOLD) {
                    byte[] zipped = zipSingle(safeName + "_v" + version + ".geojson", body);
                    return new ExportResult(zipped, safeName + "_v" + version + ".zip", "application/zip");
                }
                return new ExportResult(body, safeName + "_v" + version + ".geojson", "application/geo+json");
            }
            case "shapefile" -> {
                byte[] body = shapefileZip(rows, version, crs);
                return new ExportResult(body, safeName + "_v" + version + ".zip", "application/zip");
            }
            case "kml" -> {
                requireWgs84("KML", crs);
                byte[] body = kml(rows, version).getBytes(StandardCharsets.UTF_8);
                return new ExportResult(body, safeName + "_v" + version + ".kml",
                        "application/vnd.google-earth.kml+xml");
            }
            default -> throw ApiException.validationError("format 只能是 geojson / shapefile / kml", null);
        }
    }

    private static boolean isWgs84(String crs) {
        return crs == null || "EPSG:4326".equalsIgnoreCase(crs);
    }

    private static void requireWgs84(String format, String crs) {
        if (!isWgs84(crs)) {
            throw ApiException.validationError(format + " 只支持 EPSG:4326，投影坐标请导出 Shapefile", null);
        }
    }

    // ---------------- GeoJSON ----------------

    private String geojson(List<FeatureRow> rows, int version) {
        ObjectNode root = json.createObjectNode();
        root.put("type", "FeatureCollection");
        root.put("version", version);
        ArrayNode features = root.putArray("features");
        for (FeatureRow row : rows) {
            ObjectNode f = features.addObject();
            f.put("type", "Feature");
            f.put("id", row.featureId().toString());
            try {
                f.set("geometry", json.readTree(row.geomJson()));
            } catch (Exception e) {
                throw ApiException.internalError();
            }
            f.set("properties", props(row, version));
        }
        try {
            return json.writerWithDefaultPrettyPrinter().writeValueAsString(root);
        } catch (Exception e) {
            throw ApiException.internalError();
        }
    }

    private ObjectNode props(FeatureRow row, int version) {
        ObjectNode p = json.createObjectNode();
        p.put("poly_id", row.featureId().toString());
        p.put("cls_id", row.classId());
        p.put("cls_name", Classes.cnName(row.classId()));
        if (row.confidence() == null) {
            p.putNull("conf");
        } else {
            p.put("conf", row.confidence());
        }
        p.put("source", row.source());
        p.put("area_m2", row.areaM2());
        p.put("area_mu", Math.round(row.areaM2() * Classes.MU_PER_M2 * 10000.0) / 10000.0);
        p.put("version", version);
        if (row.modById() == null) {
            p.putNull("mod_by");
        } else {
            p.put("mod_by", row.modByUsername());
        }
        p.put("mod_at", row.modifiedAt() == null ? null : row.modifiedAt().toString());
        return p;
    }

    // ---------------- Shapefile ----------------

    private byte[] shapefileZip(List<FeatureRow> rows, int version, String crs) {
        boolean projected = "EPSG:4526".equalsIgnoreCase(crs);
        if (!projected && !isWgs84(crs)) {
            throw ApiException.validationError("Shapefile 只支持 EPSG:4326 或 EPSG:4526", null);
        }
        Path tmp = null;
        try {
            CoordinateReferenceSystem targetCrs = projected ? CRS.decode("EPSG:4526", true) : DefaultGeographicCRS.WGS84;
            MathTransform transform = projected ? CRS.findMathTransform(DefaultGeographicCRS.WGS84, targetCrs, true) : null;
            SimpleFeatureType featureType = schema(targetCrs);
            List<org.geotools.api.feature.simple.SimpleFeature> list = new ArrayList<>();
            for (FeatureRow row : rows) {
                list.add(toSimpleFeature(row, version, featureType, transform));
            }

            tmp = Files.createTempDirectory("lailcs-shp-");
            Path shp = tmp.resolve("export.shp");
            Map<String, Object> params = new HashMap<>();
            params.put("url", shp.toUri().toURL());
            params.put("create spatial index", Boolean.FALSE);

            ShapefileDataStore store = (ShapefileDataStore) new ShapefileDataStoreFactory().createNewDataStore(params);
            try {
                store.setCharset(StandardCharsets.UTF_8);
                store.createSchema(featureType);
                SimpleFeatureCollection collection = new ListFeatureCollection(store.getSchema(), list);
                try (var writer = store.getFeatureWriterAppend(store.getTypeNames()[0], null);
                     SimpleFeatureIterator it = collection.features()) {
                    while (it.hasNext()) {
                        var src = it.next();
                        var dst = writer.next();
                        for (int i = 0; i < featureType.getAttributeCount(); i++) {
                            dst.setAttribute(i, src.getAttribute(i));
                        }
                        writer.write();
                    }
                }
            } finally {
                store.dispose();
            }

            // .cpg 声明 UTF-8：QGIS 靠它正确解码 .dbf 里的中文
            Files.writeString(tmp.resolve("export.cpg"), "UTF-8", StandardCharsets.UTF_8);

            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            try (ZipOutputStream zip = new ZipOutputStream(bos)) {
                for (String ext : new String[]{".shp", ".shx", ".dbf", ".prj", ".cpg"}) {
                    Path file = tmp.resolve("export" + ext);
                    if (!Files.exists(file)) {
                        continue;
                    }
                    zip.putNextEntry(new ZipEntry("export" + ext));
                    Files.copy(file, zip);
                    zip.closeEntry();
                }
            }
            return bos.toByteArray();
        } catch (IOException | FactoryException | TransformException e) {
            throw new ApiException(500, "INTERNAL_ERROR", "生成 Shapefile 失败：" + e.getMessage(), null);
        } finally {
            if (tmp != null) {
                deleteQuietly(tmp);
            }
        }
    }

    /** 把单个文件打进 zip（GeoJSON > 100MB 时用）。 */
    private static byte[] zipSingle(String entryName, byte[] content) {
        try (java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
             ZipOutputStream zip = new ZipOutputStream(bos)) {
            zip.putNextEntry(new ZipEntry(entryName));
            zip.write(content);
            zip.closeEntry();
            zip.finish();
            return bos.toByteArray();
        } catch (IOException e) {
            throw new ApiException(500, "INTERNAL_ERROR", "打包 zip 失败：" + e.getMessage(), null);
        }
    }

    private SimpleFeatureType schema(CoordinateReferenceSystem crs) {
        SimpleFeatureTypeBuilder b = new SimpleFeatureTypeBuilder();
        b.setName("polygon");
        b.setCRS(crs);
        // 必须是具体的 MultiPolygon.class：Shapefile writer 只接受"具体几何类型"的 schema，
        // 写成 Geometry.class 会在 createSchema 时抛
        // "Cannot create a shapefile whose geometry type is class org.locationtech.jts.geom.Geometry"，
        // 那样 SHP 导出每次都会 500。
        b.add("the_geom", org.locationtech.jts.geom.MultiPolygon.class);
        b.add("poly_id", String.class);
        b.add("cls_id", Integer.class);
        b.add("cls_name", String.class);
        b.add("conf", Double.class);
        b.add("source", String.class);
        b.add("area_m2", Double.class);
        b.add("area_mu", Double.class);
        b.add("version", Integer.class);
        b.add("mod_by", String.class);
        b.add("mod_at", String.class);
        return b.buildFeatureType();
    }

    private org.geotools.api.feature.simple.SimpleFeature toSimpleFeature(
            FeatureRow row, int version, SimpleFeatureType featureType, MathTransform transform) throws TransformException {
        Geometry geom = toJts(row.geomJson());
        // schema 声明的 the_geom 是 MultiPolygon；DB 里也是 MultiPolygon，但历史数据/手工构造
        // 可能是单个 Polygon，这里统一包一层，避免 SimpleFeatureBuilder 类型校验失败。
        if (geom instanceof org.locationtech.jts.geom.Polygon poly) {
            geom = poly.getFactory().createMultiPolygon(new org.locationtech.jts.geom.Polygon[]{poly});
        }
        if (transform != null) {
            geom = JTS.transform(geom, transform);
        }
        Object[] values = {
                geom,
                row.featureId().toString(),
                row.classId(),
                Classes.cnName(row.classId()),
                row.confidence(),
                row.source(),
                row.areaM2(),
                Math.round(row.areaM2() * Classes.MU_PER_M2 * 10000.0) / 10000.0,
                version,
                row.modByUsername(),
                row.modifiedAt() == null ? null : row.modifiedAt().toString()
        };
        return new org.geotools.feature.simple.SimpleFeatureBuilder(featureType).buildFeature(null, values);
    }

    // ---------------- KML ----------------

    private String kml(List<FeatureRow> rows, int version) {
        StringBuilder sb = new StringBuilder();
        sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        sb.append("<kml xmlns=\"http://www.opengis.net/kml/2.2\"><Document>\n");
        sb.append("<name>").append(escape("导出 v" + version)).append("</name>\n");
        for (FeatureRow row : rows) {
            String name = Classes.cnName(row.classId()) + " " + String.format("%.1f", row.areaM2()) + "m2";
            sb.append("<Placemark><name>").append(escape(name)).append("</name>\n");
            sb.append("<ExtendedData>\n");
            Map<String, String> ext = new LinkedHashMap<>();
            ext.put("poly_id", row.featureId().toString());
            ext.put("cls_id", String.valueOf(row.classId()));
            ext.put("cls_name", Classes.cnName(row.classId()));
            ext.put("conf", row.confidence() == null ? "" : String.valueOf(row.confidence()));
            ext.put("source", row.source());
            ext.put("area_m2", String.valueOf(row.areaM2()));
            ext.put("area_mu", String.valueOf(Math.round(row.areaM2() * Classes.MU_PER_M2 * 10000.0) / 10000.0));
            ext.put("version", String.valueOf(version));
            ext.put("mod_by", row.modByUsername() == null ? "" : row.modByUsername());
            ext.put("mod_at", row.modifiedAt() == null ? "" : row.modifiedAt().toString());
            ext.forEach((k, v) -> sb.append("<Data name=\"").append(k).append("\"><value>")
                    .append(escape(v)).append("</value></Data>\n"));
            sb.append("</ExtendedData>\n");
            sb.append("<Style><PolyStyle><color>")
                    .append(kmlColor(Classes.color(row.classId())))
                    .append("</color></PolyStyle></Style>\n");
            Geometry geom = toJts(row.geomJson());
            boolean multipart = geom.getNumGeometries() > 1;
            if (multipart) sb.append("<MultiGeometry>");
            for (int i = 0; i < geom.getNumGeometries(); i++) {
                var polygon = (org.locationtech.jts.geom.Polygon) geom.getGeometryN(i);
                sb.append("<Polygon>");
                appendKmlRing(sb, polygon.getExteriorRing(), true);
                for (int hole = 0; hole < polygon.getNumInteriorRing(); hole++) {
                    appendKmlRing(sb, polygon.getInteriorRingN(hole), false);
                }
                sb.append("</Polygon>");
            }
            if (multipart) sb.append("</MultiGeometry>");
            sb.append("</Placemark>\n");
        }
        sb.append("</Document></kml>\n");
        return sb.toString();
    }

    private void appendKmlRing(StringBuilder sb, org.locationtech.jts.geom.LineString ring, boolean exterior) {
        String boundary = exterior ? "outerBoundaryIs" : "innerBoundaryIs";
        sb.append('<').append(boundary).append("><LinearRing><coordinates>");
        var coords = ring.getCoordinates();
        boolean reverse = org.locationtech.jts.algorithm.Orientation.isCCW(coords) != exterior;
        for (int i = 0; i < coords.length; i++) {
            if (i > 0) sb.append(' ');
            var point = coords[reverse ? coords.length - 1 - i : i];
            sb.append(point.x).append(',').append(point.y).append(",0");
        }
        sb.append("</coordinates></LinearRing></").append(boundary).append('>');
    }

    /** #RRGGBB → KML 的 aabbggrr。 */
    private static String kmlColor(String hex) {
        String rgb = hex.replace("#", "");
        return "80" + rgb.substring(4, 6) + rgb.substring(2, 4) + rgb.substring(0, 2);
    }

    private static String escape(String text) {
        return text == null ? "" : text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
    }

    // ---------------- 工具 ----------------

    public Geometry toJts(String geojson) {
        try {
            return new org.geotools.geojson.geom.GeometryJSON().read(geojson);
        } catch (Exception e) {
            throw ApiException.internalError();
        }
    }

    private static void deleteQuietly(Path dir) {
        try (var walk = Files.walk(dir)) {
            walk.sorted(java.util.Comparator.reverseOrder()).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ignored) {
                    // 尽力而为
                }
            });
        } catch (IOException ignored) {
            // 尽力而为
        }
    }

    public static String mediaTypeOf(String format) {
        return switch (format) {
            case "shapefile" -> "application/zip";
            case "kml" -> "application/vnd.google-earth.kml+xml";
            default -> "application/geo+json";
        };
    }
}
