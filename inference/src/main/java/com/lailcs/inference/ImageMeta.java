package com.lailcs.inference;

/**
 * GeoTIFF 元数据：WGS84 范围 + 像元尺寸 + 切片数。
 * mock 与 pixel 两种推理变体共用（契约 §5：patches_count 按 1024 无重叠计算）。
 */
public record ImageMeta(double minLon, double minLat, double maxLon, double maxLat,
                        int width, int height, int bands, int patchesX, int patchesY) {

    public int patchesTotal() {
        return patchesX * patchesY;
    }
}
