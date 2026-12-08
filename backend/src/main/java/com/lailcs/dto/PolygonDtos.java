package com.lailcs.dto;

import com.fasterxml.jackson.databind.JsonNode;
import com.lailcs.dto.AuthDtos.UserBrief;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/** 多边形与版本 DTO（契约 §4.5）。 */
public final class PolygonDtos {

    private PolygonDtos() {
    }

    /** 契约 §3 PolygonProperties：id 是 feature_id（跨版本稳定），version 是查询的快照版本。 */
    public record PolygonProps(UUID id, int classId, Double confidence, String source,
                               double areaM2, double areaMu, int version, int updatedInVersion,
                               UserBrief modifiedBy, OffsetDateTime modifiedAt, String reason) {
    }

    /**
     * 契约 §3 PolygonFeature：GeoJSON Feature，geometry 原样透传。
     *
     * <p>geometry 声明为 Object 而不是 JsonNode：查列表时直接塞 {@code RawValue}（DB 里
     * {@code ST_AsGeoJSON} 的原始文本），省掉"每个图斑都 parse 一次几何"的开销。
     * 5000 个图斑实测从 1537ms 降到 90ms 量级；对外的 JSON 结构完全不变。
     */
    public record PolygonFeature(String type, UUID id, Object geometry, PolygonProps properties) {
        public static PolygonFeature of(UUID id, Object geometry, PolygonProps props) {
            return new PolygonFeature("Feature", id, geometry, props);
        }
    }

    /** 契约 §3 PolygonCollection。 */
    public record PolygonCollection(String type, UUID taskId, int version, List<PolygonFeature> features) {
        public static PolygonCollection of(UUID taskId, int version, List<PolygonFeature> features) {
            return new PolygonCollection("FeatureCollection", taskId, version, features);
        }
    }

    /** 新建多边形：base_version 必填（乐观锁），class_id 1..7。 */
    public record PolygonCreate(
            @NotNull Integer baseVersion,
            @NotNull @Min(1) @Max(7) Integer classId,
            @NotNull JsonNode geometry,
            @Size(max = 200, message = "reason 最多 200 字") String reason) {
    }

    /** 修改多边形：class_id 与 geometry 至少给一个（service 校验）。 */
    public record PolygonUpdate(
            @NotNull Integer baseVersion,
            @Min(1) @Max(7) Integer classId,
            JsonNode geometry,
            @Size(max = 200, message = "reason 最多 200 字") String reason) {
    }

    /** 写操作返回：新版本号 + 新要素 + 被影响的图斑 ID（裁剪时会有额外 ID）。 */
    public record PolygonWriteResult(int version, PolygonFeature feature, List<UUID> affectedIds) {
    }

    /** 契约 §4.5：DELETE 返回 200 而不是 204，body 里带 deleted_id。 */
    public record PolygonDeleteResult(int version, UUID deletedId) {
    }

    /**
     * 批量编辑请求（[扩展]）。
     *
     * <p>{@code action="classify"} 把一批图斑统一改成 {@code class_id}（confidence 保留）；
     * {@code action="delete"} 批量逻辑删除（旧版本仍可查）。整批只产生一个版本，
     * {@code base_version} 只校验一次——这是"在图上框选一整片改成农田"这种操作能被接受的关键。</p>
     */
    public record PolygonBatch(
            @NotNull Integer baseVersion,
            @NotNull @Pattern(regexp = "classify|delete") String action,
            @NotNull @Size(min = 1, max = 2000) List<UUID> featureIds,
            @Min(1) @Max(7) Integer classId,
            @Size(max = 200) String reason) {
    }

    /** 批量编辑结果：一个 version、处理条数、被裁剪影响的相邻图斑、更新后的图斑。 */
    public record BatchWriteResult(int version, int processed, List<UUID> affectedIds, List<PolygonFeature> features) {
    }

    /** 契约 §3 Version。 */
    public record VersionOut(int version, String changeType, String changeLog, UserBrief changedBy,
                             OffsetDateTime changedAt, int polygonCount, List<UUID> affectedIds) {
    }

    public record VersionList(List<VersionOut> items) {
    }

    /** 回退到指定版本：reason 必填，base_version 做乐观锁。 */
    public record RestoreIn(@NotNull Integer baseVersion, @NotNull @Size(min = 1, max = 200) String reason) {
    }

    public record RestoreOut(int version) {
    }
}
