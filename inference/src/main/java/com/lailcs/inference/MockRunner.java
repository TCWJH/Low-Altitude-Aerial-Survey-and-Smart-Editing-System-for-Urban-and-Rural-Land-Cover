package com.lailcs.inference;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.geotools.geojson.geom.GeometryJSON;
import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.geom.Geometry;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.util.AffineTransformation;
import org.locationtech.jts.operation.union.UnaryUnionOp;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.io.File;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;

/**
 * mock 推理实现（契约 §5.2）。
 *
 * 规约为：每个 patch 上报一次进度 → 8×8 网格随机分类 → 同类格 union → 转 4326 →
 * class_id = native + 1（一次） → 回调 backend 的 /internal/infer/{id}/done。
 */
@Component
public class MockRunner {

    private static final Logger log = LoggerFactory.getLogger(MockRunner.class);
    private static final int PATCH_SIZE = 1024;
    private static final int GRID = 8;

    public record InferRequest(UUID inferenceId, String imagePath, String model, Boolean tta, String callbackUrl) {
    }

    private final StringRedisTemplate redis;
    private final ObjectMapper json;
    private final GeometryFactory geometryFactory = new GeometryFactory();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    @Value("${app.model-variant:mock}")
    private String modelVariant;

    @Value("${app.internal-token:dev-internal-token}")
    private String internalToken;

    @Value("${app.mock-patch-sleep-ms:300}")
    private long patchSleepMs;

    @Value("${app.mock-fail-rate:0}")
    private double failRate;

    public MockRunner(StringRedisTemplate redis, ObjectMapper json) {
        this.redis = redis;
        this.json = json;
    }

    public void runAsync(InferRequest request) {
        Thread thread = new Thread(() -> run(request), "mock-infer-" + request.inferenceId());
        thread.setDaemon(true);
        thread.start();
    }

    private void run(InferRequest request) {
        long started = System.currentTimeMillis();
        try {
            File file = new File(request.imagePath());
            if (!file.exists()) {
                callback(request.callbackUrl(), "failed", "影像不存在：" + request.imagePath(), started, null);
                return;
            }
            ImageMeta meta = readMeta(file);
            int total = meta.patchesTotal();
            ArrayNode features = json.createArrayNode();
            Random random = new Random();

            // 每个 patch 覆盖 1024×1024 像素的实际地理范围，网格在这里切成 8×8 块
            double patchW = (meta.maxLon() - meta.minLon()) / meta.patchesX();
            double patchH = (meta.maxLat() - meta.minLat()) / meta.patchesY();

            for (int p = 0; p < total; p++) {
                if (failRate > 0 && random.nextDouble() < failRate) {
                    callback(request.callbackUrl(), "failed", "CUDA OOM at patch " + p, started, null);
                    return;
                }
                int px = p % meta.patchesX();
                int py = p / meta.patchesX();
                double minLon = meta.minLon() + px * patchW;
                double minLat = meta.minLat() + py * patchH;
                buildPatchFeatures(features, minLon, minLat, patchW, patchH, random);

                ObjectNode progress = json.createObjectNode();
                progress.put("patches_done", p + 1);
                progress.put("patches_total", total);
                progress.put("current_patch", p + 1);
                redis.convertAndSend("infer:progress:" + request.inferenceId(), progress.toString());
                Thread.sleep(patchSleepMs);
            }

            ObjectNode collection = json.createObjectNode();
            collection.put("type", "FeatureCollection");
            collection.set("features", features);
            callback(request.callbackUrl(), "succeeded", null, started, collection);
        } catch (Exception e) {
            log.error("mock 推理失败 {}", request.inferenceId(), e);
            callback(request.callbackUrl(), "failed", e.toString(), started, null);
        }
    }

    private void buildPatchFeatures(ArrayNode out, double minLon, double minLat,
                                    double patchW, double patchH, Random random) throws Exception {
        double cellW = patchW / GRID;
        double cellH = patchH / GRID;
        Map<Integer, List<Geometry>> byClass = new HashMap<>();
        for (int gy = 0; gy < GRID; gy++) {
            for (int gx = 0; gx < GRID; gx++) {
                int classId = 1 + random.nextInt(7);
                // 先把角点量化到 6 位小数（约 0.1m）再建格：否则相邻格边界差 1e-9，
                // union 后坐标看似重合，写出 GeoJSON 时被截断成同一顶点 → PostGIS 判自相交。
                double x0 = q(minLon + gx * cellW);
                double y0 = q(minLat + gy * cellH);
                double x1 = q(minLon + (gx + 1) * cellW);
                double y1 = q(minLat + (gy + 1) * cellH);
                Geometry cell = geometryFactory.toGeometry(new Envelope(x0, x1, y0, y1));
                byClass.computeIfAbsent(classId, k -> new ArrayList<>()).add(cell);
            }
        }
        for (Map.Entry<Integer, List<Geometry>> entry : byClass.entrySet()) {
            Geometry merged = UnaryUnionOp.union(entry.getValue());
            if (!merged.isValid()) {
                // 兜底：契约要求 inference 交付的几何一定合法，宁可丢掉极小碎片也要 build 通过
                merged = merged.buffer(0);
            }
            if (merged.isEmpty()) {
                continue;
            }
            ObjectNode feature = out.addObject();
            feature.put("type", "Feature");
            ObjectNode props = feature.putObject("properties");
            props.put("class_id", entry.getKey());
            props.put("confidence", Math.round((0.3 + random.nextDouble() * 0.69) * 100.0) / 100.0);
            feature.set("geometry", json.readTree(new GeometryJSON(6).toString(merged)));
        }
    }

    /** 量化到 6 位小数：1e-6 度约 0.1m，远小于 30m 像元，不会影响演示效果。 */
    private static double q(double v) {
        return Math.round(v * 1e6) / 1e6;
    }

    private void callback(String url, String status, String error, long started, ObjectNode features) {
        try {
            ObjectNode body = json.createObjectNode();
            body.put("status", status);
            if (error != null) {
                body.put("error", error);
            }
            body.put("elapsed_ms", System.currentTimeMillis() - started);
            if (features == null) {
                body.putNull("features");
            } else {
                body.set("features", features);
            }
            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(url))
                    .timeout(Duration.ofSeconds(30))
                    .header("Content-Type", "application/json")
                    .header("X-Internal-Token", internalToken)
                    .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8))
                    .build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() >= 300) {
                log.warn("回调失败 {}: {} {}", url, response.statusCode(), response.body());
            }
        } catch (Exception e) {
            log.error("回调异常 {}: {}", url, e.toString());
        }
    }

    /** 读 GeoTIFF 的空间范围与切片数（真模型会用它做滑窗，mock 只用来说明 patches_total）。 */
    public ImageMeta readMeta(File file) throws Exception {
        return ImageReaders.readMeta(file);
    }
}
