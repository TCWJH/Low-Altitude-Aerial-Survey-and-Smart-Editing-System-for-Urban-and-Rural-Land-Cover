package com.lailcs.dto;

import java.time.OffsetDateTime;
import java.util.List;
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
                           String capturedAt, String previewUrl, OffsetDateTime createdAt) {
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
