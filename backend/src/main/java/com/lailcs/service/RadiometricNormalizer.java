package com.lailcs.service;

import org.geotools.coverage.grid.GridCoverage2D;
import org.geotools.coverage.grid.GridCoverageFactory;
import org.geotools.coverage.grid.io.GridCoverage2DReader;
import org.geotools.gce.geotiff.GeoTiffReader;
import org.geotools.gce.geotiff.GeoTiffWriter;
import org.geotools.api.geometry.Bounds;
import org.springframework.stereotype.Component;

import javax.imageio.stream.FileImageInputStream;
import javax.imageio.stream.ImageInputStream;
import java.awt.image.Raster;
import java.awt.image.SampleModel;
import java.awt.image.WritableRaster;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * 像素级辐射归一化：把"目标影像"的亮度分布对齐到"参考影像"。
 *
 * <p>为什么需要它：变化监测拿两期分类结果相减。模型对亮度敏感，同一块地只要两期曝光/季节/
 * 太阳高度角不同就会判成两个类别——实测 Davis 2018 与 2022 平均亮度只差约 10%，却产出了
 * 17 块变化片、8.9 万平方米的"水体变建筑"。告警只能提示风险，把像素对齐才能从源头少犯错。</p>
 *
 * <p>算法（每波段独立做直方图匹配）：</p>
 * <ol>
 *   <li>抽样统计参考影像与目标影像每波段的灰度直方图（抽样上限约 200 万样本）；</li>
 *   <li>把直方图归一化成累积分布；</li>
 *   <li>对目标影像的每个灰度桶，用同一分位数在参考影像里找对应灰度，形成单调不减的查找表；</li>
 *   <li>逐像元查表，写出一份新的 GeoTIFF，CRS / 仿射变换 / 波段数 / 数据类型与原图一致。</li>
 * </ol>
 *
 * <p>刻意不做：不重投影、不改分辨率、不裁切；不做分块 Wallis（局部光照差异留给低置信度标记）；
 * 不覆盖原图（归一化结果写新文件，由调用方决定是否替换）。</p>
 */
@Component
public class RadiometricNormalizer {

    /** 单波段抽样样本上限，避免大图吃满内存。 */
    private static final int MAX_SAMPLES = 2_000_000;

    /** 8 位影像 256 桶；16 位影像 4096 桶（桶宽 16）。 */
    private static final int BINS_8 = 256;
    private static final int BINS_16 = 4096;

    /** 归一化可记录信息，用于报告"到底调了多少"。 */
    public record Result(String method, double gain, double offset,
                         double sourceMean, double referenceMean,
                         int width, int height, int bands) {
    }

    /** 单幅影像的抽样统计：每波段直方图 + 均值 + 样本数。 */
    private record Stats(int bands, int bins, int binWidth, int maxValue,
                         int[][] counts, double[] meanSum, long[] samples) {

        double mean(int band) {
            return samples[band] == 0 ? 0 : meanSum[band] / samples[band];
        }

        long total(int band) {
            return samples[band];
        }
    }

    /**
     * 把 {@code source} 的亮度分布对齐到 {@code reference}，结果写到 {@code out}。
     *
     * @throws IllegalArgumentException 波段数不一致、或影像不是 8/16 位整型时
     */
    public Result harmonize(File source, File reference, Path out) throws IOException {
        GridCoverage2D srcCoverage = null;
        GridCoverage2D refCoverage = null;
        GridCoverage2DReader srcReader = null;
        GridCoverage2DReader refReader = null;
        ImageInputStream srcInput = null;
        ImageInputStream refInput = null;
        try {
            srcInput = new FileImageInputStream(source);
            srcReader = new GeoTiffReader(srcInput);
            srcCoverage = srcReader.read(null);

            refInput = new FileImageInputStream(reference);
            refReader = new GeoTiffReader(refInput);
            refCoverage = refReader.read(null);

            Raster src = srcCoverage.getRenderedImage().getData();
            Raster ref = refCoverage.getRenderedImage().getData();
            if (src.getNumBands() != ref.getNumBands()) {
                throw new IllegalArgumentException("两期影像波段数不一致（参考 " + ref.getNumBands()
                        + "，目标 " + src.getNumBands() + "），无法做辐射归一化");
            }

            Stats srcStats = statistics(src);
            Stats refStats = statistics(ref);

            int bands = src.getNumBands();
            int[][] lut = new int[bands][];
            double gainSum = 0;
            double offsetSum = 0;
            for (int b = 0; b < bands; b++) {
                lut[b] = match(srcStats, refStats, b);
                double sm = srcStats.mean(b);
                double rm = refStats.mean(b);
                double gain = sm <= 0 ? 1.0 : rm / sm;
                gainSum += gain;
                offsetSum += rm - gain * sm;
            }

            WritableRaster target = Raster.createWritableRaster(src.getSampleModel(),
                    new java.awt.Point(0, 0));
            applyLut(src, target, lut, srcStats.binWidth());

            GridCoverageFactory factory = new GridCoverageFactory();
            Bounds envelope = srcCoverage.getEnvelope();
            GridCoverage2D harmonized = factory.create("harmonized", target, envelope);
            try {
                Path parent = out.toAbsolutePath().getParent();
                if (parent != null) {
                    Files.createDirectories(parent);
                }
                // 不传压缩参数：GeoTools 的压缩需要 GeoTiffWriteParams，直接塞 Map 会被当成格式名
                GeoTiffWriter writer = new GeoTiffWriter(out.toFile());
                try {
                    writer.write(harmonized, null);
                } finally {
                    writer.dispose();
                }
            } finally {
                harmonized.dispose(true);
            }

            return new Result("histogram_match", round(gainSum / bands), round(offsetSum / bands),
                    round(srcStats.mean(0)), round(refStats.mean(0)),
                    src.getWidth(), src.getHeight(), bands);
        } finally {
            disposeQuietly(srcCoverage);
            disposeQuietly(refCoverage);
            closeQuietly(srcReader);
            closeQuietly(refReader);
            closeQuietly(srcInput);
            closeQuietly(refInput);
        }
    }

    private static Stats statistics(Raster raster) {
        int bands = raster.getNumBands();
        int maxValue = maxValueOf(raster.getSampleModel());
        int bins = maxValue <= 255 ? BINS_8 : BINS_16;
        int binWidth = Math.max(1, (maxValue + 1) / bins);
        int[][] counts = new int[bands][bins];
        double[] meanSum = new double[bands];
        long[] samples = new long[bands];

        int w = raster.getWidth();
        int h = raster.getHeight();
        long total = (long) w * h;
        int step = (int) Math.max(1, Math.ceil(Math.sqrt(total / (double) MAX_SAMPLES)));
        int[] row = new int[bands];
        for (int y = 0; y < h; y += step) {
            for (int x = 0; x < w; x += step) {
                raster.getPixel(x, y, row);
                for (int b = 0; b < bands; b++) {
                    int v = row[b];
                    if (v < 0) {
                        continue;
                    }
                    counts[b][Math.min(bins - 1, v / binWidth)]++;
                    meanSum[b] += v;
                    samples[b]++;
                }
            }
        }
        return new Stats(bands, bins, binWidth, maxValue, counts, meanSum, samples);
    }

    /** 按分位数把目标直方图映射到参考直方图，返回"目标灰度桶 → 参考灰度值"。 */
    private static int[] match(Stats src, Stats ref, int band) {
        int[] lut = new int[src.bins()];
        long srcTotal = src.total(band);
        long refTotal = ref.total(band);
        if (srcTotal == 0 || refTotal == 0) {
            for (int i = 0; i < lut.length; i++) {
                lut[i] = Math.min(src.maxValue(), i * src.binWidth());
            }
            return lut;
        }
        int[] srcCounts = src.counts()[band];
        int[] refCounts = ref.counts()[band];
        long srcAcc = 0;
        long refAcc = 0;
        int refBin = 0;
        for (int b = 0; b < src.bins(); b++) {
            srcAcc += srcCounts[b];
            double target = srcAcc / (double) srcTotal;
            while (refBin < ref.bins() - 1) {
                long next = refAcc + refCounts[refBin];
                if (next / (double) refTotal >= target) {
                    break;
                }
                refAcc = next;
                refBin++;
            }
            // 映射到参考桶中心，避免整条曲线偏半个桶
            lut[b] = Math.min(src.maxValue(), refBin * ref.binWidth() + ref.binWidth() / 2);
        }
        return lut;
    }

    private static void applyLut(Raster src, WritableRaster target, int[][] lut, int binWidth) {
        int w = src.getWidth();
        int h = src.getHeight();
        int bands = src.getNumBands();
        int[] row = new int[bands];
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                src.getPixel(x, y, row);
                for (int b = 0; b < bands; b++) {
                    int v = row[b];
                    if (v < 0) {
                        target.setSample(x, y, b, 0);
                        continue;
                    }
                    target.setSample(x, y, b, lut[b][Math.min(lut[b].length - 1, v / binWidth)]);
                }
            }
        }
    }

    private static int maxValueOf(SampleModel model) {
        int bits = model.getSampleSize(0);
        if (bits > 16) {
            throw new IllegalArgumentException("浮点/32 位影像不支持直方图匹配，请上传 8 位或 16 位整型 GeoTIFF");
        }
        return bits > 8 ? 65535 : 255;
    }

    private static double round(double v) {
        return Math.round(v * 10000d) / 10000d;
    }

    private static void disposeQuietly(GridCoverage2D coverage) {
        if (coverage != null) {
            try {
                coverage.dispose(true);
            } catch (Exception ignore) {
                // 释放失败不影响结果
            }
        }
    }

    private static void closeQuietly(Object closeable) {
        if (closeable instanceof AutoCloseable auto) {
            try {
                auto.close();
            } catch (Exception ignore) {
                // 同上
            }
        }
    }
}
