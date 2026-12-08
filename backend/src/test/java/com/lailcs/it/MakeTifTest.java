package com.lailcs.it;

import org.geotools.coverage.grid.GridCoverage2D;
import org.geotools.coverage.grid.GridCoverageFactory;
import org.geotools.gce.geotiff.GeoTiffWriter;
import org.geotools.geometry.jts.ReferencedEnvelope;
import org.geotools.referencing.CRS;
import org.junit.jupiter.api.Test;
import org.geotools.api.referencing.crs.CoordinateReferenceSystem;

import java.awt.image.BufferedImage;
import java.awt.image.WritableRaster;
import java.io.File;
import java.util.Random;

import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 测试数据生成器：写一张 2048×1536 的 3 波段 GeoTIFF（EPSG:32650，30m 分辨率）。
 *
 * <p>不需要提交二进制测试数据文件（几 MB 塞进 git 没意义），
 * 需要时跑这个测试生成 target/test-2048.tif 就行。
 */
public class MakeTifTest {

    @Test
    public void writeTestTiff() throws Exception {
        int width = 2048;
        int height = 1536;
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        WritableRaster raster = image.getRaster();
        Random random = new Random(42);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                raster.setSample(x, y, 0, 40 + random.nextInt(120));
                raster.setSample(x, y, 1, 60 + random.nextInt(120));
                raster.setSample(x, y, 2, 50 + random.nextInt(120));
            }
        }

        CoordinateReferenceSystem crs = CRS.decode("EPSG:32650", true);
        ReferencedEnvelope env = new ReferencedEnvelope(500000, 500000 + width * 30.0,
                3400000, 3400000 + height * 30.0, crs);
        GridCoverage2D coverage = new GridCoverageFactory().create("test", image, env);

        File out = new File("target/test-2048.tif");
        out.getParentFile().mkdirs();
        new GeoTiffWriter(out).write(coverage, null);
        assertTrue(out.length() > 1024 * 1024, "生成的 GeoTIFF 太小，可能写失败了");
        System.out.println("WROTE " + out.getAbsolutePath() + " (" + out.length() + " bytes)");
    }
}
