package com.lailcs.dto;

import java.time.OffsetDateTime;
import java.util.List;
import jakarta.validation.constraints.NotNull;
import java.util.UUID;

/** 影像 DTO（契约 §4.3）。 */
public final class ImageDtos {

    private ImageDtos() {
    }

    /**
     * 契约 §3 Image。
     * captured_at 来自 GeoTIFF 的 TIFFTAG_DATETIME，可能是 null，统一按字符串返回。
     */
    public record ImageOut(UUID id, UUID taskId, String filename, long sizeBytes, int width, int height,
                           String crs, Double resolutionM, List<Double> bbox, int patchesCount,
                           String capturedAt, String previewUrl, OffsetDateTime createdAt,
                           Double meanLuma, boolean harmonized, String radiometryMethod,
                           UUID radiometryReference) {
    }

    /** 归一化请求：以哪一期影像为亮度参考（通常是对比期的基期任务）。 */
    public record HarmonizeIn(@NotNull UUID referenceTaskId, String method) {
    }

    /**
     * 归一化结果。{@code gain}/{@code offset} 是各波段均值，用来说明"整体亮度被调了多少"，
     * 前端显示成"已归一化 · 增益 0.91"这类徽章。
     */
    public record HarmonizeResult(List<ImageOut> images, String method, double gain, double offset,
                                  UUID referenceTaskId, int normalized) {
    }

    /** 单文件失败原因（契约 §4.3：部分成功，失败项进 failed[]）。 */
    public record UploadFailure(String filename, String code, String message) {
    }

    /** 上传响应：全失败也是 201，只是 uploaded 为空。 */
    public record UploadResult(List<ImageOut> uploaded, List<UploadFailure> failed) {
    }

    public record ImageList(List<ImageOut> items) {
    }
}
