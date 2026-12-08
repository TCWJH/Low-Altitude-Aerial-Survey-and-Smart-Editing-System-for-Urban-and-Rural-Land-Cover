package com.lailcs.inference;

import org.geotools.coverage.grid.GridCoverage2D;
import org.geotools.gce.geotiff.GeoTiffReader;
import org.geotools.referencing.CRS;

import java.awt.image.RenderedImage;
import java.io.File;

/** GeoTIFF 读取工具：WGS84 范围 + 像元信息（mock 与 pixel 变体共用）。 */
public final class ImageReaders {
    static final int PATCH_SIZE = 1024;

    private ImageReaders() {
    }

    static int patchCount(int pixels) {
        return (pixels - 1) / PATCH_SIZE + 1;
    }

    /** 读范围与切片数。不缓存像素：大图整读耗内存，pixel 变体按 patch 区域取。 */
    public static ImageMeta readMeta(File file) throws Exception {
        GeoTiffReader reader = new GeoTiffReader(file);
        try {
            GridCoverage2D coverage = reader.read(null);
            var env = coverage.getEnvelope2D();
            var crs = coverage.getCoordinateReferenceSystem();
            RenderedImage image = coverage.getRenderedImage();
            int width = image.getWidth();
            int height = image.getHeight();
            int bands = image.getSampleModel().getNumBands();

            var wgs84 = CRS.decode("EPSG:4326", true);
            var transform = CRS.findMathTransform(crs, wgs84, true);
            var env4326 = org.geotools.geometry.jts.JTS.transform(env, transform);

            int px = patchCount(width);
            int py = patchCount(height);
            return new ImageMeta(env4326.getMinX(), env4326.getMinY(), env4326.getMaxX(), env4326.getMaxY(),
                    width, height, bands, px, py);
        } finally {
            reader.dispose();
        }
    }
}
