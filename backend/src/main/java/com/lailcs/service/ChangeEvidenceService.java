package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import org.geotools.api.referencing.crs.CoordinateReferenceSystem;
import org.geotools.api.referencing.operation.MathTransform;
import org.geotools.coverage.grid.GridCoverage2D;
import org.geotools.coverage.grid.io.GridCoverage2DReader;
import org.geotools.gce.geotiff.GeoTiffReader;
import org.geotools.geometry.jts.JTS;
import org.geotools.referencing.CRS;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.Geometry;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.LinearRing;
import org.locationtech.jts.geom.Polygon;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import javax.imageio.stream.FileImageInputStream;
import javax.imageio.stream.ImageInputStream;
import java.awt.image.Raster;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/**
 * 变化"双证据"里的影像证据：一块变化片的两期像元到底变没变。
 *
 * <p>为什么需要它：两期分类结果相减得到的"变化"包含两种东西——地物真的变了，以及模型在同一块地上
 * 给出了不同标签（标签抖动、边界漂移）。后者在图上是一堆几十平方米的碎块，答辩时会被问
 * "这些变化凭什么说是真的"。逐片在两期原始影像上抽样比对，能把"标签抖了、影像没变"的碎块挑出来。</p>
 *
 * <p>方法：对每块变化片，在其几何范围内随机取至多 {@value #SAMPLES_PER_PATCH} 个像元（固定随机种子，
 * 同一输入结果可复现），取两期同名像元的三波段均值，按
 * {@code |a-b| / max(a,b,1) > }{@value #THRESHOLD} 记为"该像元变了"，
 * 变化像元占比即 {@code image_support}（0..1）。</p>
 *
 * <p>边界（写清楚，免得被过度解读）：</p>
 * <ul>
 *   <li>它只回答"影像变了没有"，不回答"变成什么类"。基期把旱地判成水体这种情况，两期影像都真的变了，
 *       支持度会很高，得靠基期质量门去抓——这是两种互补的失败模式。</li>
 *   <li>支持度只有在两期辐射可比时才有意义。未做归一化时，亮度差本身就会让支持度虚高；
 *       调用方应先看 {@code radiometry.comparable}。</li>
 *   <li>两期影像分辨率/范围不一致时，超出范围的点不计入样本；样本不足 20 个返回 null，不猜。</li>
 * </ul>
 */
@Component
public class ChangeEvidenceService {

    private static final Logger log = LoggerFactory.getLogger(ChangeEvidenceService.class);

    /** 像元"变了"的归一化差值阈值。0.20–0.25 在实测数据上稳定（0.15 噪声多、0.30 开始漏真变化）。 */
    public static final double THRESHOLD = 0.25;

    /** 每块变化片的抽样上限。1500 个点足以把 95% 置信区间的半宽压到 ±2.5%。 */
    private static final int SAMPLES_PER_PATCH = 1500;

    /** 拒绝采样尝试上限：细长多边形里命中率低，但不能无限试。 */
    private static final int MAX_ATTEMPTS = SAMPLES_PER_PATCH * 40;

    /** 样本少于这个数就不出结论（避免"3 个像元里有 2 个变了"被当成 67%）。 */
    private static final int MIN_VALID_SAMPLES = 20;

    /** 两期都接近黑（无有效数据/云影）的像元不计入样本。 */
    private static final int DARK_CUTOFF = 8;

    /** 单块变化片的证据。{@code support} 为 null 表示样本不足或落在影像范围外。 */
    public record Evidence(int samples, Double support) {
        public boolean supported() {
            return support != null && support >= THRESHOLD;
        }
    }

    /**
     * 对每块变化片算影像支持度。
     *
     * @param baselineFile   基期影像（原始 GeoTIFF）
     * @param comparisonFile 对比期影像
     * @param geometries     变化片几何（GeoJSON Polygon / MultiPolygon 节点）
     * @return 与 {@code geometries} 一一对应的证据列表
     */
    public List<Evidence> evaluate(File baselineFile, File comparisonFile, List<JsonNode> geometries)
            throws IOException, org.geotools.api.referencing.FactoryException,
            org.geotools.api.referencing.operation.NoninvertibleTransformException {
        GridCoverage2D baseline = null;
        GridCoverage2D comparison = null;
        GridCoverage2DReader baseReader = null;
        GridCoverage2DReader compReader = null;
        ImageInputStream baseInput = null;
        ImageInputStream compInput = null;
        try {
            baseInput = new FileImageInputStream(baselineFile);
            baseReader = new GeoTiffReader(baseInput);
            baseline = baseReader.read(null);

            compInput = new FileImageInputStream(comparisonFile);
            compReader = new GeoTiffReader(compInput);
            comparison = compReader.read(null);

            Raster baseRaster = baseline.getRenderedImage().getData();
            Raster compRaster = comparison.getRenderedImage().getData();
            int bands = Math.min(baseRaster.getNumBands(), compRaster.getNumBands());
            if (bands < 1) {
                throw new IllegalArgumentException("影像没有可用波段，无法做证据比对");
            }
            MathTransform baseToGrid = baseline.getGridGeometry().getGridToCRS2D().inverse();
            MathTransform compToGrid = comparison.getGridGeometry().getGridToCRS2D().inverse();
            // 变化片几何是 GeoJSON（经纬度）；影像可能是 4326，也可能是投影坐标（测试影像是 EPSG:32650）
            MathTransform baseCrsToWorld = CRS.findMathTransform(
                    CRS.decode("EPSG:4326", true),
                    baseline.getCoordinateReferenceSystem(), true);
            MathTransform compCrsToWorld = CRS.findMathTransform(
                    CRS.decode("EPSG:4326", true),
                    comparison.getCoordinateReferenceSystem(), true);

            GeometryFactory factory = new GeometryFactory();
            List<Evidence> out = new ArrayList<>(geometries.size());
            for (int i = 0; i < geometries.size(); i++) {
                out.add(evaluatePatch(geometries.get(i), factory, baseRaster, compRaster, bands,
                        baseToGrid, compToGrid, baseCrsToWorld, compCrsToWorld, i));
            }
            return out;
        } finally {
            disposeQuietly(baseline);
            disposeQuietly(comparison);
            disposeReader(baseReader);
            disposeReader(compReader);
            closeQuietly(baseInput);
            closeQuietly(compInput);
        }
    }

    private Evidence evaluatePatch(JsonNode geojson, GeometryFactory factory,
                                   Raster baseRaster, Raster compRaster, int bands,
                                   MathTransform baseToGrid, MathTransform compToGrid,
                                   MathTransform baseCrsToWorld, MathTransform compCrsToWorld,
                                   int seed) {
        Geometry geometry = parse(geojson, factory);
        if (geometry == null || geometry.isEmpty()) {
            return new Evidence(0, null);
        }
        Geometry inBaseCrs;
        try {
            inBaseCrs = JTS.transform(geometry, baseCrsToWorld);
        } catch (Exception e) {
            log.debug("变化片 {} 转换到基期影像坐标系失败：{}", seed, e.toString());
            return new Evidence(0, null);
        }

        Random random = new Random(0x5EEDL + seed);
        var env = inBaseCrs.getEnvelopeInternal();
        int hits = 0;
        int valid = 0;
        double[] basePixel = new double[bands];
        double[] compPixel = new double[bands];
        for (int attempt = 0; attempt < MAX_ATTEMPTS && valid < SAMPLES_PER_PATCH; attempt++) {
            double x = env.getMinX() + random.nextDouble() * Math.max(env.getWidth(), 1e-9);
            double y = env.getMinY() + random.nextDouble() * Math.max(env.getHeight(), 1e-9);
            var point = factory.createPoint(new Coordinate(x, y));
            if (!inBaseCrs.contains(point)) {
                continue;
            }
            int col = pixelIndex(baseToGrid, x, y, 0);
            int row = pixelIndex(baseToGrid, x, y, 1);
            if (!inside(baseRaster, col, row)) {
                continue;
            }
            int compCol = pixelIndex(compToGrid, x, y, 0);
            int compRow = pixelIndex(compToGrid, x, y, 1);
            if (!inside(compRaster, compCol, compRow)) {
                continue;
            }
            baseRaster.getPixel(col, row, basePixel);
            compRaster.getPixel(compCol, compRow, compPixel);
            double a = mean(basePixel, bands);
            double b = mean(compPixel, bands);
            if (a <= DARK_CUTOFF && b <= DARK_CUTOFF) {
                continue;
            }
            double diff = Math.abs(a - b) / Math.max(Math.max(a, b), 1);
            valid++;
            if (diff > THRESHOLD) {
                hits++;
            }
        }
        if (valid < MIN_VALID_SAMPLES) {
            return new Evidence(valid, null);
        }
        return new Evidence(valid, (double) hits / valid);
    }

    private static double mean(double[] bands, int count) {
        double sum = 0;
        for (int i = 0; i < count; i++) {
            sum += bands[i];
        }
        return sum / count;
    }

    /** CRS 坐标 → 栅格行列号；用 floor 取所在像元。 */
    private static int pixelIndex(MathTransform crsToGrid, double x, double y, int ordinate) {
        try {
            double[] src = {x, y};
            double[] dst = new double[2];
            crsToGrid.transform(src, 0, dst, 0, 1);
            return (int) Math.floor(dst[ordinate]);
        } catch (Exception e) {
            return -1;
        }
    }

    private static boolean inside(Raster raster, int col, int row) {
        return col >= 0 && row >= 0 && col < raster.getWidth() && row < raster.getHeight();
    }

    /** 手工解析 GeoJSON 几何，避免为一个多边形引入 gt-geojson 依赖。 */
    static Geometry parse(JsonNode node, GeometryFactory factory) {
        if (node == null || node.isMissingNode() || node.isNull()) {
            return null;
        }
        String type = node.path("type").asText();
        JsonNode coordinates = node.path("coordinates");
        if ("Polygon".equals(type)) {
            return polygon(coordinates, factory);
        }
        if ("MultiPolygon".equals(type)) {
            List<Polygon> polygons = new ArrayList<>();
            for (JsonNode ringSet : coordinates) {
                Polygon polygon = polygon(ringSet, factory);
                if (polygon != null) {
                    polygons.add(polygon);
                }
            }
            return factory.createMultiPolygon(polygons.toArray(new Polygon[0]));
        }
        return null;
    }

    private static Polygon polygon(JsonNode rings, GeometryFactory factory) {
        if (rings == null || !rings.isArray() || rings.isEmpty()) {
            return null;
        }
        LinearRing shell = ring(rings.get(0), factory);
        if (shell == null) {
            return null;
        }
        List<LinearRing> holes = new ArrayList<>();
        for (int i = 1; i < rings.size(); i++) {
            LinearRing hole = ring(rings.get(i), factory);
            if (hole != null) {
                holes.add(hole);
            }
        }
        return factory.createPolygon(shell, holes.toArray(new LinearRing[0]));
    }

    private static LinearRing ring(JsonNode coordinates, GeometryFactory factory) {
        if (coordinates == null || coordinates.size() < 4) {
            return null;
        }
        Coordinate[] points = new Coordinate[coordinates.size()];
        for (int i = 0; i < points.length; i++) {
            JsonNode point = coordinates.get(i);
            if (point.size() < 2) {
                return null;
            }
            points[i] = new Coordinate(point.get(0).asDouble(), point.get(1).asDouble());
        }
        return factory.createLinearRing(points);
    }

    private static void disposeQuietly(GridCoverage2D coverage) {
        if (coverage != null) {
            try {
                coverage.dispose(true);
            } catch (Exception ignored) {
                // 释放失败不影响已经算出的结果
            }
        }
    }

    private static void disposeReader(GridCoverage2DReader reader) {
        if (reader != null) {
            try {
                reader.dispose();
            } catch (Exception ignored) {
                // 同上
            }
        }
    }

    private static void closeQuietly(AutoCloseable closeable) {
        if (closeable != null) {
            try {
                closeable.close();
            } catch (Exception ignored) {
                // 同上
            }
        }
    }
}
