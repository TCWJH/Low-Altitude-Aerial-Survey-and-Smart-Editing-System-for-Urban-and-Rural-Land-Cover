package com.lailcs.domain;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.UUID;

/**
 * 数据库行对象（只做数据载体，不含业务逻辑）。
 *
 * <p>几何列统一以 **WKT/EWKB 文本** 形式取出，由 service 决定怎么序列化：
 * 读出来用 {@code ST_AsGeoJSON(geom)::text}，写进去用 {@code ST_GeomFromGeoJSON(:json)}。
 */
public final class Rows {

    private Rows() {
    }

    /** users 表。 */
    public record UserRow(UUID id, String username, String passwordHash, String role,
                          String displayName, boolean active, OffsetDateTime createdAt) {
    }

    /**
     * tasks 表；bbox 为 null 表示还没有影像。
     *
     * <p>{@code assignee} 是显示名缓存，{@code assigneeId} 才是外键真身（见 db/09-hardening.sql）；
     * {@code deletedAt} 非空表示在回收站里，{@code archivedAt} 非空表示审核通过后被冻结。</p>
     */
    public record TaskRow(UUID id, String name, String description, String assignee, UUID assigneeId,
                          LocalDate deadline, String status, UUID ownerId, int currentVersion,
                          Double minLon, Double minLat, Double maxLon, Double maxLat,
                          OffsetDateTime deletedAt, String deleteReason, UUID deletedBy,
                          OffsetDateTime archivedAt,
                          OffsetDateTime createdAt, OffsetDateTime updatedAt) {

        /** 是否在回收站里。 */
        public boolean deleted() {
            return deletedAt != null;
        }

        /** 是否已归档（审核通过、冻结成果）。 */
        public boolean archived() {
            return archivedAt != null;
        }
    }

    /** images 表。 */
    public record ImageRow(UUID id, UUID taskId, String filename, String filePath, String previewPath,
                           long sizeBytes, int width, int height, String crs, Double resolutionM,
                           Double minLon, Double minLat, Double maxLon, Double maxLat,
                           int patchesCount, String capturedAt, Double meanLuma,
                           OffsetDateTime harmonizedAt, String radiometryMethod, UUID radiometryReference,
                           OffsetDateTime createdAt) {

        /** 是否已做过像素级辐射归一化（前端据此显示徽章）。 */
        public boolean harmonized() {
            return harmonizedAt != null;
        }
    }

    /** inferences 表；percent 由 patches_done / patches_total 现算，不落库。 */
    public record InferenceRow(UUID id, UUID taskId, UUID imageId, UUID batchId, String status,
                               String model, boolean tta, int patchesTotal, int patchesDone,
                               Integer currentPatch, String resultPath, String error,
                               OffsetDateTime createdAt, OffsetDateTime startedAt, OffsetDateTime finishedAt) {
    }

    /** versions 表。 */
    public record VersionRow(int version, String changeType, String changeLog, OffsetDateTime changedAt,
                             int polygonCount, java.util.List<UUID> affectedIds,
                             UUID userId, String username) {
    }

    /** reviews 表（submit / approve / reject，不改版本号）。 */
    public record ReviewRow(int version, String action, String comment, OffsetDateTime createdAt,
                            UUID userId, String username) {
    }

    /** notifications 表。 */
    public record NotificationRow(UUID id, UUID userId, UUID taskId, String type, String message,
                                  boolean read, OffsetDateTime createdAt) {
    }

    /** review_issues 表（图斑级审核问题）。 */
    public record ReviewIssueRow(UUID id, UUID taskId, UUID featureId, double lng, double lat,
                                 int version, String category, String comment, String status,
                                 boolean blocking, String fixNote, Integer fixedVersion,
                                 UUID raisedById, String raisedBy, OffsetDateTime raisedAt,
                                 UUID fixedById, String fixedBy, OffsetDateTime fixedAt,
                                 UUID resolvedById, String resolvedBy, OffsetDateTime resolvedAt,
                                 String source, String severity, String ruleCode,
                                 Double anchoredConfidence) {
    }
}
