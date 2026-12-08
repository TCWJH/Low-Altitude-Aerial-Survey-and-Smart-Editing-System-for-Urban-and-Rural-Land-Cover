package com.lailcs.dto;

import com.lailcs.dto.AuthDtos.UserBrief;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/** 图斑级审核问题 DTO（[扩展] 接口，契约 §4.10）。 */
public final class ReviewIssueDtos {

    private ReviewIssueDtos() {
    }

    public record ReviewIssueOut(UUID id, UUID taskId, UUID featureId, List<Double> point,
                                 int version, String category, String comment, String status,
                                 boolean blocking, String fixNote, Integer fixedVersion,
                                 UserBrief raisedBy, OffsetDateTime raisedAt,
                                 UserBrief fixedBy, OffsetDateTime fixedAt,
                                 UserBrief resolvedBy, OffsetDateTime resolvedAt) {
    }

    /** 提出问题：定位点必填；锚定图斑可选。 */
    public record ReviewIssueCreate(
            UUID featureId,
            @NotNull @Size(min = 2, max = 2, message = "定位点必须是 [经度, 纬度]") List<@NotNull Double> point,
            @NotBlank @Pattern(regexp = "^(wrong_class|boundary|missing|extra|other)$",
                    message = "类别只能是 wrong_class/boundary/missing/extra/other") String category,
            @NotBlank @Size(max = 500, message = "问题说明最多 500 字") String comment,
            Boolean blocking) {
    }

    /** 调查员整改完成：open -> fixed。 */
    public record ReviewIssueFix(@NotBlank @Size(max = 500, message = "处理说明最多 500 字") String note) {
    }

    /** 审核员复核：confirm -> resolved；return -> 退回 open。 */
    public record ReviewIssueResolve(
            @NotBlank @Pattern(regexp = "^(confirm|return)$", message = "action 只能是 confirm 或 return")
            String action) {
    }
}
