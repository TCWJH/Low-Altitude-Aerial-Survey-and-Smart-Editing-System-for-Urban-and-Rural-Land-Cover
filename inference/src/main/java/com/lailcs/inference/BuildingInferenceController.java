package com.lailcs.inference;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.PreDestroy;
import org.geotools.api.metadata.spatial.PixelOrientation;
import org.geotools.coverage.util.CoverageUtilities;
import org.geotools.gce.geotiff.GeoTiffReader;
import org.geotools.geojson.geom.GeometryJSON;
import org.geotools.geometry.jts.JTS;
import org.geotools.referencing.CRS;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Semaphore;

@RestController
public class BuildingInferenceController {
    private static final Logger log = LoggerFactory.getLogger(BuildingInferenceController.class);
    private static final int MAX_PIXELS = 4_194_304;
    private final ObjectMapper json;
    private final Path uploadRoot;
    private final Path modelPath;
    private final byte[] internalToken;
    private final Semaphore active = new Semaphore(1);
    private OnnxTileModel model;

    public BuildingInferenceController(ObjectMapper json,
                                       @Value("${UPLOAD_DIR:/data/uploads}") String uploadRoot,
                                       @Value("${BUILDING_MODEL_PATH:/models/hd-net-whu.onnx}") String modelPath,
                                       @Value("${app.internal-token:dev-internal-token}") String token) {
        this.json = json;
        this.uploadRoot = Path.of(uploadRoot);
        this.modelPath = Path.of(modelPath);
        this.internalToken = token.getBytes(StandardCharsets.UTF_8);
    }

    @GetMapping("/infer/buildings/model")
    public ResponseEntity<?> model(@RequestHeader(value = "X-Internal-Token", required = false) String token) {
        if (!allowed(token)) return error(403, "FORBIDDEN", "内部服务授权失败");
        ObjectNode description = json.createObjectNode();
        boolean available = false;
        if (Files.isRegularFile(modelPath)) {
            try {
                buildingModel();
                available = true;
            } catch (RuntimeException | ai.onnxruntime.OrtException e) {
                log.warn("无法加载 HD-Net", e);
            }
        }
        description.put("available", available);
        description.put("name", "HD-Net");
        description.put("architecture", "High-resolution decoupled network");
        description.put("training_data", "WHU Aerial Building Dataset");
        description.put("reference_url", "https://doi.org/10.1016/j.isprsjprs.2024.01.022");
        description.put("nominal_resolution_m", 0.3);
        description.put("max_pixels", MAX_PIXELS);
        return ResponseEntity.ok(description);
    }

    @PostMapping("/infer/buildings")
    public ResponseEntity<?> extract(@RequestHeader(value = "X-Internal-Token", required = false) String token,
                                     @RequestBody Request input) {
        if (!allowed(token)) return error(403, "FORBIDDEN", "内部服务授权失败");
        if (input.imageId() == null || input.imagePath() == null || !Double.isFinite(input.threshold())
                || input.threshold() < .1 || input.threshold() > .95 || !Double.isFinite(input.minAreaM2())
                || input.minAreaM2() < 0 || input.minAreaM2() > 10000) {
            return error(422, "BUILDING_INPUT", "影像或建筑提取参数无效");
        }
        if (!Files.isRegularFile(modelPath)) {
            return error(503, "BUILDING_MODEL_UNAVAILABLE", "建筑模型权重尚未安装");
        }
        if (!active.tryAcquire()) return error(429, "BUILDING_BUSY", "已有建筑提取正在运行，请稍后重试");
        try {
            Path source = Path.of(input.imagePath()).toRealPath();
            if (!source.startsWith(uploadRoot.toRealPath()) || !Files.isRegularFile(source)) {
                return error(404, "BUILDING_IMAGE_MISSING", "无法读取该任务的原始影像");
            }
            return ResponseEntity.ok(run(input, source));
        } catch (java.nio.file.NoSuchFileException e) {
            return error(404, "BUILDING_IMAGE_MISSING", "无法读取该任务的原始影像");
        } catch (IllegalArgumentException e) {
            return error(422, "BUILDING_INPUT", e.getMessage());
        } catch (Exception e) {
            log.error("建筑提取失败 {}", input.imageId(), e);
            return error(503, "BUILDING_EXTRACTION_FAILED", "建筑提取失败，请检查模型文件和影像格式");
        } finally {
            active.release();
        }
    }

    private ObjectNode run(Request input, Path source) throws Exception {
        long started = System.nanoTime();
        var reader = new GeoTiffReader(source.toFile());
        try {
            var dimensions = reader.getOriginalGridRange().getSpan(0) * (long) reader.getOriginalGridRange().getSpan(1);
            if (dimensions > MAX_PIXELS) throw new IllegalArgumentException("单景建筑提取上限为 419 万像素，请先裁切影像");
            var coverage = reader.read(null);
            var image = coverage.getRenderedImage();
            var model = buildingModel();
            if (model.tileCount(image.getWidth(), image.getHeight()) > 36) {
                throw new IllegalArgumentException("影像长边需要过多切片，请裁切较小范围后重试");
            }
            int alpha = image.getColorModel() != null && image.getColorModel().hasAlpha()
                    ? image.getColorModel().getNumColorComponents() : -1;
            var noData = CoverageUtilities.getNoDataProperty(coverage);
            var prediction = model.predict(image.getData(), noData == null ? Double.NaN : noData.getAsSingleValue(),
                    alpha, input.threshold(), Boolean.TRUE.equals(input.tta()));

            var result = json.createObjectNode();
            result.put("type", "FeatureCollection");
            result.put("image_id", input.imageId().toString());
            result.put("model", "HD-Net");
            result.put("threshold", input.threshold());
            result.put("min_area_m2", input.minAreaM2());
            var features = result.putArray("features");
            var geometryJson = new GeometryJSON(9);
            var wgs = CRS.decode("EPSG:4326", true);
            var toWgs = CRS.findMathTransform(coverage.getCoordinateReferenceSystem2D(), wgs, true);
            var geographicBounds = JTS.transform(coverage.getEnvelope2D(), toWgs);
            double lon = geographicBounds.centre().getX();
            double lat = geographicBounds.centre().getY();
            int zone = Math.max(1, Math.min(60, (int) Math.floor((lon + 180) / 6) + 1));
            int epsg = lat > 84 ? 3413 : lat < -80 ? 3031 : (lat >= 0 ? 32600 : 32700) + zone;
            var meter = CRS.findMathTransform(wgs, CRS.decode("EPSG:" + epsg, true), true);
            var grid = coverage.getGridGeometry().getGridToCRS2D(PixelOrientation.UPPER_LEFT);
            var outlines = RasterOutlines.extract(prediction, 2, 12000, image.getMinX(), image.getMinY(), .75);
            double areaSum = 0;
            for (var outline : outlines) {
                var shape = JTS.transform(JTS.transform(outline.geometry(), grid), toWgs);
                double area = JTS.transform(shape, meter).getArea();
                if (!Double.isFinite(area) || area < input.minAreaM2()) continue;
                String id = "B-" + (features.size() + 1);
                var feature = features.addObject().put("type", "Feature").put("id", id);
                feature.set("geometry", json.readTree(geometryJson.toString(shape)));
                feature.putObject("properties").put("building_id", id).put("area_m2", area).put("score", outline.score());
                areaSum += area;
            }
            result.put("candidate_count", features.size());
            result.put("total_area_m2", areaSum);
            result.put("elapsed_ms", (System.nanoTime() - started) / 1_000_000);
            return result;
        } finally {
            reader.dispose();
        }
    }

    private boolean allowed(String token) {
        return token != null && MessageDigest.isEqual(internalToken, token.getBytes(StandardCharsets.UTF_8));
    }

    private synchronized OnnxTileModel buildingModel() throws ai.onnxruntime.OrtException {
        if (model == null) model = new OnnxTileModel(modelPath, 1);
        return model;
    }

    private ResponseEntity<?> error(int status, String code, String message) {
        return ResponseEntity.status(status).body(Map.of("code", code, "message", message));
    }

    @PreDestroy
    void close() throws ai.onnxruntime.OrtException {
        if (model != null) model.close();
    }

    public record Request(UUID imageId, String imagePath, double threshold, double minAreaM2, Boolean tta) {}
}
