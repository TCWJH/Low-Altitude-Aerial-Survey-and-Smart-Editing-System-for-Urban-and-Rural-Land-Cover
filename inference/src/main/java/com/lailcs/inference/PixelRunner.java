package com.lailcs.inference;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.geotools.api.metadata.spatial.PixelOrientation;
import org.geotools.api.referencing.operation.MathTransform;
import org.geotools.coverage.util.CoverageUtilities;
import org.geotools.gce.geotiff.GeoTiffReader;
import org.geotools.geometry.jts.JTS;
import org.geotools.referencing.CRS;
import org.geotools.geojson.geom.GeometryJSON;
import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.geom.Geometry;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.operation.union.UnaryUnionOp;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.awt.Rectangle;
import java.awt.image.DataBuffer;
import java.awt.image.IndexColorModel;
import java.awt.image.Raster;
import java.awt.image.RenderedImage;
import java.io.File;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import jakarta.annotation.PreDestroy;

/**
 * pixel 推理变体（半真，MODEL_VARIANT=pixel）：
 *
 * <p>读 GeoTIFF 像素做无监督规则分类，代替 mock 的随机掷骰子，让演示图斑贴合影像内容：
 * 有近红外波段（如 NAIP 的 R,G,B,NIR）时用 NDVI 分植被/农田，否则用绿色指数 ExG；
 * 水体看低亮度偏蓝，建筑看高亮度高纹理，道路看中高亮度低纹理，裸地看红&gt;绿&gt;蓝。
 *
 * <p>对外协议与 mock 完全一致（每 patch 报进度 → 按格分类 → 同类 union → 转 4326 →
 * class_id = 1..7 → 回调 /internal/infer/{id}/done），前后端零改动。
 */
@Component
public class PixelRunner {

    private static final Logger log = LoggerFactory.getLogger(PixelRunner.class);
    private static final int PATCH_SIZE = ImageReaders.PATCH_SIZE;
    private static final int GRID = 16;

    /** 每类的基础置信度（规则分类没有真实概率，给演示一个稳定合理的值）。 */
    private static final Map<Integer, Double> BASE_CONF = Map.of(
            2, 0.72,   // 建筑
            3, 0.65,   // 道路
            4, 0.80,   // 水体
            5, 0.60,   // 裸地
            6, 0.85,   // 植被
            7, 0.78,   // 农田
            1, 0.35);  // 背景

    private final StringRedisTemplate redis;
    private final ObjectMapper json;
    private final GeometryFactory geometryFactory = new GeometryFactory();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private final Set<String> unavailableModels = ConcurrentHashMap.newKeySet();
    private LandCoverModels.Model activeModel;
    private OnnxTileModel learnedModel;
    private volatile boolean defaultChecked;

    @Value("${app.internal-token:dev-internal-token}")
    private String internalToken;

    @Value("${PIXEL_FOURTH_BAND_NIR:false}")
    private boolean fourthBandNir;

    public PixelRunner(StringRedisTemplate redis, ObjectMapper json) {
        this.redis = redis;
        this.json = json;
    }

    public boolean isAvailable(LandCoverModels.Model model) {
        return model.installed() && !unavailableModels.contains(model.id());
    }

    public boolean defaultReady(LandCoverModels.Model model) {
        if (isAvailable(model) && !defaultChecked) warmDefault(model);
        return defaultChecked && isAvailable(model);
    }

    private synchronized void warmDefault(LandCoverModels.Model model) {
        if (defaultChecked) return;
        try {
            load(model);
        } catch (RuntimeException | ai.onnxruntime.OrtException e) {
            log.warn("无法加载七类地表分割默认模型 {}", model.id(), e);
        }
        defaultChecked = true;
    }

    private OnnxTileModel load(LandCoverModels.Model model) throws ai.onnxruntime.OrtException {
        if (!model.equals(activeModel)) {
            closeLearnedModel();
            try {
                learnedModel = new OnnxTileModel(model.weights(), 7);
                activeModel = model;
                unavailableModels.remove(model.id());
            } catch (RuntimeException | ai.onnxruntime.OrtException e) {
                unavailableModels.add(model.id());
                throw e;
            }
        }
        return learnedModel;
    }

    @PreDestroy
    synchronized void closeLearnedModel() throws ai.onnxruntime.OrtException {
        if (learnedModel != null) learnedModel.close();
        learnedModel = null;
        activeModel = null;
    }

    public void runAsync(MockRunner.InferRequest request, LandCoverModels.Model model) {
        Thread thread = new Thread(() -> {
            if (model == null) run(request, null);
            else runLearned(request, model);
        }, "pixel-infer-" + request.inferenceId());
        thread.setDaemon(true);
        thread.start();
    }

    public ImageMeta readMeta(File file) throws Exception {
        return ImageReaders.readMeta(file);
    }

    // Hold the single native session for the full image while another queued job may select a different model.
    private synchronized void runLearned(MockRunner.InferRequest request, LandCoverModels.Model model) {
        try {
            run(request, load(model));
        } catch (RuntimeException | ai.onnxruntime.OrtException e) {
            log.error("加载地表分割模型失败 {}", model.id(), e);
            callback(request.callbackUrl(), "failed", "无法加载模型 " + model.name(), System.currentTimeMillis(), null);
        }
    }

    private void run(MockRunner.InferRequest request, OnnxTileModel model) {
        boolean learned = model != null;
        long started = System.currentTimeMillis();
        try {
            File file = new File(request.imagePath());
            if (!file.exists()) {
                callback(request.callbackUrl(), "failed", "影像不存在：" + request.imagePath(), started, null);
                return;
            }
            ArrayNode features = json.createArrayNode();
            GeoTiffReader reader = new GeoTiffReader(file);
            try {
                var coverage = reader.read(null);
                RenderedImage image = coverage.getRenderedImage();
                int width = image.getWidth();
                int height = image.getHeight();
                int columns = ImageReaders.patchCount(width);
                int total = columns * ImageReaders.patchCount(height);
                var gridToWorld = coverage.getGridGeometry().getGridToCRS2D(PixelOrientation.UPPER_LEFT);
                var worldToWgs84 = CRS.findMathTransform(coverage.getCoordinateReferenceSystem2D(),
                        CRS.decode("EPSG:4326", true), true);
                var noData = CoverageUtilities.getNoDataProperty(coverage);
                double missing = noData == null ? Double.NaN : noData.getAsSingleValue();

                int bands = image.getSampleModel().getNumBands();
                var colors = image.getColorModel();
                int alpha = colors != null && colors.hasAlpha() ? colors.getNumColorComponents() : -1;
                var palette = colors instanceof IndexColorModel indexed ? indexed : null;
                boolean rgb = palette != null || bands >= 3 && alpha != 1;
                boolean namedNir = bands >= 4 && coverage.getSampleDimension(3).getDescription()
                        .toString(java.util.Locale.ROOT).matches("(?i).*\\b(nir|near[ -]?infrared)\\b.*");
                boolean hasNir = bands >= 4 && alpha < 0 && (namedNir || fourthBandNir);
                var layout = new BandLayout(rgb, hasNir, alpha, palette, missing, sampleScale(image));
                if (learned && (palette != null || bands < 3 || alpha == 1)) {
                    callback(request.callbackUrl(), "failed", "七类训练模型需要至少三个 RGB 波段的 GeoTIFF", started, null);
                    return;
                }

                for (int p = 0; p < total; p++) {
                    int offsetX = (p % columns) * PATCH_SIZE;
                    int offsetY = (p / columns) * PATCH_SIZE;
                    int x = image.getMinX() + offsetX;
                    int y = image.getMinY() + offsetY;
                    Raster raster = image.getData(new Rectangle(x, y,
                            Math.min(PATCH_SIZE, width - offsetX), Math.min(PATCH_SIZE, height - offsetY)));
                    if (learned) {
                        buildLearnedFeatures(model, features, raster, layout, gridToWorld, worldToWgs84,
                                Boolean.TRUE.equals(request.tta()));
                    } else {
                        buildPatchFeatures(features, raster, layout, gridToWorld, worldToWgs84);
                    }

                    ObjectNode progress = json.createObjectNode();
                    progress.put("patches_done", p + 1);
                    progress.put("patches_total", total);
                    progress.put("current_patch", p + 1);
                    redis.convertAndSend("infer:progress:" + request.inferenceId(), progress.toString());
                }
            } finally {
                reader.dispose();
            }
            if (features.isEmpty()) {
                callback(request.callbackUrl(), "failed", "影像没有可分析的有效像元", started, null);
                return;
            }

            ObjectNode collection = json.createObjectNode();
            collection.put("type", "FeatureCollection");
            collection.set("features", features);
            callback(request.callbackUrl(), "succeeded", null, started, collection);
        } catch (Exception e) {
            log.error("pixel 推理失败 {}", request.inferenceId(), e);
            callback(request.callbackUrl(), "failed", e.toString(), started, null);
        }
    }

    private record BandLayout(boolean rgb, boolean hasNir, int alpha, IndexColorModel palette,
                              double noData, double scale) {}
    private record Cell(Geometry shape, double confidence, boolean partial) {}
    private record CellStats(double r, double g, double b, double nir, double texture, double validFraction) {}

    private void buildLearnedFeatures(OnnxTileModel model, ArrayNode out, Raster raster, BandLayout bands, MathTransform gridToWorld,
                                      MathTransform worldToWgs84, boolean tta) throws Exception {
        var prediction = model.predict(raster, bands.noData(), bands.alpha(), 0, tta);
        var outlines = RasterOutlines.extract(prediction, 1, 12000, raster.getMinX(), raster.getMinY(), 0);
        var geometryJson = new GeometryJSON(9);
        for (var outline : outlines) {
            var area = JTS.transform(JTS.transform(outline.geometry(), gridToWorld), worldToWgs84);
            var feature = out.addObject().put("type", "Feature");
            feature.set("geometry", json.readTree(geometryJson.toString(area)));
            feature.putObject("properties").put("class_id", outline.label())
                    .put("confidence", Math.max(0, Math.min(1, outline.score())));
        }
    }


    private void buildPatchFeatures(ArrayNode out, Raster raster, BandLayout bands,
                                    MathTransform gridToWorld, MathTransform worldToWgs84) throws Exception {
        int width = raster.getWidth();
        int height = raster.getHeight();
        int cols = Math.min(GRID, Math.max(1, (width + 63) / 64));
        int rows = Math.min(GRID, Math.max(1, (height + 63) / 64));
        Map<Integer, List<Cell>> cellsByClass = new TreeMap<>();
        for (int row = 0; row < rows; row++) {
            for (int col = 0; col < cols; col++) {
                int x0 = raster.getMinX() + col * width / cols;
                int x1 = raster.getMinX() + (col + 1) * width / cols;
                int y0 = raster.getMinY() + row * height / rows;
                int y1 = raster.getMinY() + (row + 1) * height / rows;
                CellStats s = sample(raster, bands, x0, y0, x1, y1);
                if (s.validFraction() < 0.5) {
                    continue;
                }
                int category = bands.rgb() ? classify(s.r(), s.g(), s.b(), s.nir(), s.texture(), bands.hasNir())
                        : classifyGray(s.g(), s.texture());
                double penalty = 0.35 * (1 - s.validFraction());
                if (category != 2) {
                    penalty += Math.min(.16, Math.max(0, s.texture() - 18) / 150);
                }
                boolean partial = s.validFraction() < 1;
                Geometry outline = partial ? visibleShape(raster, bands, x0, y0, x1, y1)
                        : geometryFactory.toGeometry(new Envelope(x0, x1, y0, y1));
                if (outline.isEmpty()) continue;
                var cell = new Cell(outline, Math.max(.20, BASE_CONF.get(category) - penalty), partial);
                cellsByClass.computeIfAbsent(category, key -> new ArrayList<>()).add(cell);
            }
        }
        for (var entry : cellsByClass.entrySet()) {
            var cells = entry.getValue();
            // 在整数像元网格中合并，只在写出时投影，可保留边缘小切片和旋转影像的真实形状。
            Geometry merged = UnaryUnionOp.union(cells.stream().map(Cell::shape).toList());
            for (int i = 0; i < merged.getNumGeometries(); i++) {
                Geometry component = merged.getGeometryN(i);
                if (component.isEmpty() || component.getDimension() != 2) {
                    continue;
                }
                double confidence = cells.stream()
                        .filter(cell -> component.getEnvelopeInternal().intersects(cell.shape().getEnvelopeInternal()))
                        .mapToDouble(cell -> cell.confidence() * areaIn(component, cell)).sum()
                        / component.getArea();
                Geometry projected = JTS.transform(JTS.transform(component, gridToWorld), worldToWgs84);
                if (!projected.isValid()) {
                    projected = projected.buffer(0);
                }
                if (projected.isEmpty()) {
                    continue;
                }
                ObjectNode feature = out.addObject();
                feature.put("type", "Feature");
                ObjectNode props = feature.putObject("properties");
                props.put("class_id", entry.getKey());
                props.put("confidence", Math.round(confidence * 100.0) / 100.0);
                feature.set("geometry", json.readTree(new GeometryJSON(9).toString(projected)));
            }
        }
    }

    private static double areaIn(Geometry component, Cell cell) {
        if (cell.partial()) return component.intersection(cell.shape()).getArea();
        return component.covers(cell.shape().getInteriorPoint()) ? cell.shape().getArea() : 0;
    }

    private Geometry visibleShape(Raster raster, BandLayout bands, int x0, int y0, int x1, int y1) {
        List<Geometry> strips = new ArrayList<>();
        for (int y = y0; y < y1; y++) {
            int start = -1;
            for (int x = x0; x <= x1; x++) {
                if (x < x1 && visible(raster, bands, x, y)) {
                    if (start < 0) start = x;
                } else if (start >= 0) {
                    strips.add(geometryFactory.toGeometry(new Envelope(start, x, y, y + 1)));
                    start = -1;
                }
            }
        }
        return strips.isEmpty() ? geometryFactory.createPolygon() : UnaryUnionOp.union(strips);
    }

    private static boolean visible(Raster raster, BandLayout bands, int x, int y) {
        double r = raster.getSampleDouble(x, y, 0);
        double g = bands.rgb() && bands.palette() == null ? raster.getSampleDouble(x, y, 1) : r;
        double b = bands.rgb() && bands.palette() == null ? raster.getSampleDouble(x, y, 2) : r;
        return Double.isFinite(r + g + b) && !(r == bands.noData() && g == bands.noData() && b == bands.noData())
                && (bands.palette() != null ? bands.palette().getAlpha((int) r) > 0
                        : bands.alpha() < 0 || raster.getSampleDouble(x, y, bands.alpha()) > 0);
    }

    private CellStats sample(Raster raster, BandLayout bands, int x0, int y0, int x1, int y1) {
        double rSum = 0, gSum = 0, bSum = 0, nirSum = 0, luminance = 0, squares = 0;
        int count = 0, taken = 0;
        for (int y = y0; y < y1; y += Math.max(1, (y1 - y0) / 8)) {
            for (int x = x0; x < x1; x += Math.max(1, (x1 - x0) / 8)) {
                taken++;
                double r = raster.getSampleDouble(x, y, 0);
                double g = bands.rgb() && bands.palette() == null ? raster.getSampleDouble(x, y, 1) : r;
                double b = bands.rgb() && bands.palette() == null ? raster.getSampleDouble(x, y, 2) : r;
                double nir = bands.hasNir() ? raster.getSampleDouble(x, y, 3) : 0;
                if (!visible(raster, bands, x, y) || !Double.isFinite(nir)) {
                    continue;
                }
                if (bands.palette() != null) {
                    int index = (int) r;
                    r = bands.palette().getRed(index);
                    g = bands.palette().getGreen(index);
                    b = bands.palette().getBlue(index);
                }
                rSum += r;
                gSum += g;
                bSum += b;
                nirSum += nir;
                double average = (r + g + b) / 3;
                luminance += average;
                squares += average * average;
                count++;
            }
        }
        if (count == 0) {
            return new CellStats(0, 0, 0, 0, 0, 0);
        }
        double scale = bands.palette() == null ? bands.scale() : 1;
        double mean = luminance / count;
        double stdDev = Math.sqrt(Math.max(0, squares / count - mean * mean)) * scale;
        return new CellStats(rSum / count * scale, gSum / count * scale, bSum / count * scale,
                nirSum / count * scale, stdDev, (double) count / taken);
    }

    private static double sampleScale(RenderedImage image) {
        var model = image.getSampleModel();
        int type = model.getDataType();
        if (type == DataBuffer.TYPE_BYTE || type == DataBuffer.TYPE_USHORT) {
            return 255.0 / (Math.scalb(1.0, model.getSampleSize(0)) - 1.0);
        }
        return 1.0;
    }

    private static int classifyGray(double bright, double texture) {
        if (bright > 140 && texture > 22) return 2;
        if (bright > 110 && texture <= 18) return 3;
        return 1;
    }

    /** 规则分类（阈值基于归一化到 0-255 的波段均值）。 */
    static int classify(double r, double g, double b, double nir, double brightStd, boolean hasNir) {
        double bright = (r + g + b) / 3;
        if (hasNir) {
            double ndvi = nir + r > 1e-6 ? (nir - r) / (nir + r) : 0;
            if (ndvi < 0.1 && bright < 110 && b >= r) {
                return 4; // 水体：暗 + 偏蓝 + 无植被
            }
            if (ndvi >= 0.55) {
                return 6; // 植被：高 NDVI（乔木/灌丛）
            }
            if (ndvi >= 0.28) {
                return 7; // 农田：中高 NDVI（作物）
            }
            if (bright > 145 && brightStd > 24) {
                return 2; // 建筑：亮 + 纹理强
            }
            if (bright > 115 && brightStd <= 18 && ndvi < 0.2) {
                return 3; // 道路：中亮 + 均匀
            }
            if (r > g && g > b && bright >= 90 && ndvi < 0.28) {
                return 5; // 裸地：红 > 绿 > 蓝
            }
            return 1; // 背景：阴影/混合像元
        }
        double exg = 2 * g - r - b; // 绿色指数（无 NIR 时的 NDVI 替身）
        if (bright < 90 && b >= r + 4 && b >= g - 14) {
            return 4;
        }
        if (exg >= 60) {
            return 6;
        }
        if (exg >= 20) {
            return 7;
        }
        if (bright > 140 && brightStd > 22) {
            return 2;
        }
        if (bright > 110 && brightStd <= 18 && g < r + 15) {
            return 3;
        }
        if (r > g && g > b && bright >= 85 && bright < 175) {
            return 5;
        }
        return 1;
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
}
