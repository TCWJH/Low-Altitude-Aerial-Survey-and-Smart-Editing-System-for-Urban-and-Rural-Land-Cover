package com.lailcs.dto;

import java.util.List;
import java.util.UUID;

/** 统计、推理进度、报告 DTO（契约 §4.4 / §4.6 / §4.7）。 */
public final class StatsDtos {

    private StatsDtos() {
    }

    /** 契约 §3 StatsItem：固定 7 项，ratio = area_m2 / total_area_m2。 */
    public record StatsItem(int classId, double areaM2, double areaMu, long polygonCount, double ratio) {
    }

    /** 契约 §3 Stats：scope ∈ task | bbox | ids。 */
    public record StatsOut(UUID taskId, int version, String scope,
                           double totalAreaM2, double totalAreaMu, List<StatsItem> items) {
    }

    /** 契约 §3 Progress.images 里的一项。 */
    public record ProgressImage(UUID imageId, UUID inferenceId, String status,
                                int patchesTotal, int patchesDone) {
    }

    /**
     * 契约 §3 Progress。
     * status 是**推理状态**（queued/running/succeeded/failed/cancelled），从未推理时为 null。
     */
    public record ProgressOut(UUID taskId, String status, int percent, int patchesTotal, int patchesDone,
                              UUID currentImageId, Integer currentPatch, Long etaSeconds, String error,
                              java.time.OffsetDateTime startedAt, java.time.OffsetDateTime finishedAt,
                              List<ProgressImage> images) {
    }

    /** 契约 §4.4 启动推理请求。 */
    public record InferStart(String model, Boolean tta, List<UUID> imageIds) {
    }

    /** 契约 §4.4：立即返回，不阻塞。 */
    public record InferAccepted(UUID taskId, List<UUID> inferenceIds, int patchesTotal) {
    }

    /** 报告创建请求（map_snapshot 是前端截的地图 PNG，base64，可选）。 */
    public record ReportRequest(Integer version, String mapSnapshot) {
    }

    /** 契约 §3 Report。 */
    public record ReportOut(UUID id, UUID taskId, int version, String status, String downloadUrl,
                            String error, java.time.OffsetDateTime createdAt) {
    }
}
