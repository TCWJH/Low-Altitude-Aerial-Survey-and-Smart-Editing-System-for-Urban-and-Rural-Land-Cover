package com.lailcs.dto;

import com.lailcs.dto.AuthDtos.ReviewRecordOut;
import com.lailcs.dto.AuthDtos.UserBrief;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/** 任务相关 DTO（契约 §4.2）。 */
public final class TaskDtos {

    private TaskDtos() {
    }

    /**
     * 契约 §3 Task。
     * bbox 是 [minLon,minLat,maxLon,maxLat]，没有影像时为 null。
     *
     * <p>{@code assignee} 是显示名（等价于 users.username），{@code assigneeId} 是外键真身：
     * 只改显示名的场景（如用户改名）由数据库触发器保证两者一致。前端可以继续只用 assignee，
     * 需要做"点名字进用户详情"时用 assigneeId。</p>
     */
    public record TaskOut(UUID id, String name, String description, String assignee, UUID assigneeId,
                          LocalDate deadline,
                          String status, UserBrief owner, int currentVersion, int imageCount,
                          List<Double> bbox, ReviewRecordOut lastReview,
                          OffsetDateTime createdAt, OffsetDateTime updatedAt,
                          OffsetDateTime deletedAt, OffsetDateTime archivedAt) {
    }

    /** 回收站里的一条：任务本体 + 谁在什么时候因为什么删的（恢复时给用户看）。 */
    public record TrashTaskOut(TaskOut task, OffsetDateTime deletedAt, String deleteReason, UserBrief deletedBy) {
    }

    /** 契约 §4.2：name 1-50，description ≤500，assignee ≤50。 */
    public record TaskCreate(
            @NotBlank @Size(min = 1, max = 50, message = "任务名称 1-50 字") String name,
            @Size(max = 500, message = "描述最多 500 字") String description,
            @Size(max = 50, message = "assignee 最多 50 字") String assignee,
            LocalDate deadline) {
    }

    /** 契约 §4.2：PATCH 只允许改这 4 个字段，不能改 status。 */
    public record TaskPatch(
            @Size(min = 1, max = 50, message = "任务名称 1-50 字") String name,
            @Size(max = 500, message = "描述最多 500 字") String description,
            @Size(max = 50, message = "assignee 最多 50 字") String assignee,
            LocalDate deadline) {
    }

    /** 提交审核：意见可选。 */
    public record SubmitIn(@Size(max = 500) String comment) {
    }

    /** 审核：action 只允许 approve / reject，reject 必须带 comment（service 校验）。 */
    public record ReviewIn(
            @NotBlank @Pattern(regexp = "^(approve|reject)$", message = "action 只能是 approve 或 reject") String action,
            @Size(max = 500) String comment) {
    }
}
