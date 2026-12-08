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

    /**
     * 契约 §3 Stats：scope ∈ task | bbox | ids（[扩展] 增加覆盖度三个字段）。
     *
     * <p>{@code uncoveredAreaM2} = 调查范围面积 − 图斑覆盖面积，{@code coverageRatio} = 覆盖 / 范围。
     * 只报"7 类各多少"会让人以为加起来就是全部；覆盖率低说明还有区域没被分割出来（或影像有 nodata），
     * 这是"面积口径闭合"的关键一环。</p>
     */
    public record StatsOut(UUID taskId, int version, String scope,
                           double totalAreaM2, double totalAreaMu,
                           double uncoveredAreaM2, double uncoveredAreaMu, double coverageRatio,
                           List<StatsItem> items) {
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
