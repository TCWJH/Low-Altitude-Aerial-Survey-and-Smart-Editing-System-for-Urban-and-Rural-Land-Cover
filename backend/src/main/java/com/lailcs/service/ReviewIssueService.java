package com.lailcs.service;

import com.lailcs.common.ApiException;
import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.ReviewIssueRow;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.domain.Rows.UserRow;
import com.lailcs.dto.AuthDtos.UserBrief;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueCreate;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueFix;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueOut;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueResolve;
import com.lailcs.repo.NotificationRepository;
import com.lailcs.repo.PolygonRepository;
import com.lailcs.repo.ReviewIssueRepository;
import com.lailcs.repo.UserRepository;
import com.lailcs.security.AuthPrincipal;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

/**
 * 图斑级审核问题（[扩展] 契约 §4.10）：
 * 审核员在地图上点图斑（或空白处）提问题 → 调查员定位整改并填写处理说明 →
 * 审核员确认解决或退回。阻断问题未清零时任务不能通过审核（见 {@link TaskService#review}）。
 */
@Service
public class ReviewIssueService {

    private final ReviewIssueRepository issues;
    private final UserRepository users;
    private final NotificationRepository notifications;
    private final TaskService tasks;
    private final PolygonRepository polygons;

    public ReviewIssueService(ReviewIssueRepository issues, UserRepository users,
                              NotificationRepository notifications, TaskService tasks, PolygonRepository polygons) {
        this.issues = issues;
        this.users = users;
        this.notifications = notifications;
        this.tasks = tasks;
        this.polygons = polygons;
    }

    // ---------------- 权限 ----------------

    /** 提出问题/复核：reviewer 或 admin。 */
    private void requireReviewer(AuthPrincipal principal) {
        if (!principal.canSeeAllTasks()) {
            throw ApiException.forbidden("只有审核员或管理员可以操作审核问题");
        }
    }

    private TaskRow lockReviewing(AuthPrincipal principal, UUID taskId) {
        TaskRow task = tasks.getForEdit(principal, taskId, true);
        TaskState.ensureAction(task, "review");
        return task;
    }

    // ---------------- 用例 ----------------

    @Transactional
    public ReviewIssueOut create(AuthPrincipal principal, UUID taskId, ReviewIssueCreate body) {
        requireReviewer(principal);
        TaskRow task = lockReviewing(principal, taskId);

        double lng = body.point().get(0);
        double lat = body.point().get(1);
        if (!Double.isFinite(lng) || !Double.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90) {
            throw ApiException.validationError("定位点超出经纬度范围", null);
        }
        boolean blocking = body.blocking() == null || body.blocking();
        if (body.featureId() != null && polygons.taskIdOfFeature(body.featureId()).filter(taskId::equals).isEmpty()) {
            throw ApiException.validationError("请在当前任务版本中选择要定位的图斑", null);
        }

        UUID id = UUID.randomUUID();
        issues.insert(id, taskId, body.featureId(), lng, lat, task.currentVersion(),
                body.category(), body.comment().trim(), blocking, principal.id());
        notifyAssignee(task, "审核员在任务「" + task.name() + "」提出了新问题：" + truncate(body.comment(), 80));

        ReviewIssueRow row = issues.findById(id).orElseThrow(() -> ApiException.notFound("审核问题"));
        return toOut(row);
    }

    public List<ReviewIssueOut> list(AuthPrincipal principal, UUID taskId, String status,
                                     String source, String sort) {
        tasks.getForView(principal, taskId);
        return issues.listByTask(taskId, status, source, sort).stream().map(this::toOut).toList();
    }

    /** 各来源待处理数（审核队列 tab 的计数）。 */
    public java.util.Map<String, Long> openCounts(AuthPrincipal principal, UUID taskId) {
        tasks.getForView(principal, taskId);
        return issues.countOpenBySource(taskId);
    }

    /** 调查员整改完成：open -> fixed，通知提出问题的审核员复核。 */
    @Transactional
    public ReviewIssueOut fix(AuthPrincipal principal, UUID issueId, ReviewIssueFix body) {
        TaskRow task = tasks.getForParticipantAction(principal, getIssue(issueId).taskId());
        TaskState.ensureAction(task, "review");
        ReviewIssueRow issue = getIssue(issueId);
        if (!"open".equals(issue.status())) {
            throw ApiException.stateInvalid("审核问题");
        }
        issues.markFixed(issueId, body.note().trim(), task.currentVersion(), principal.id());
        if (issue.raisedById() != null && !issue.raisedById().equals(principal.id())) {
            notifications.insert(issue.raisedById(), task.id(), "reject",
                    "任务「" + task.name() + "」的问题已整改，等待你复核");
        }
        return toOut(issues.findById(issueId).orElseThrow(() -> ApiException.notFound("审核问题")));
    }

    /** 审核员复核：confirm -> resolved；return -> 退回 open 并通知调查员。 */
    @Transactional
    public ReviewIssueOut resolve(AuthPrincipal principal, UUID issueId, ReviewIssueResolve body) {
        requireReviewer(principal);
        TaskRow task = lockReviewing(principal, getIssue(issueId).taskId());
        if (!"fixed".equals(getIssue(issueId).status())) {
            throw new ApiException(409, "ISSUE_STATE_INVALID", "只有待复核的问题可以确认或退回");
        }
        if ("confirm".equals(body.action())) {
            issues.markResolved(issueId, principal.id());
        } else {
            issues.reopen(issueId);
            notifyAssignee(task, "任务「" + task.name() + "」的问题被退回，请重新整改");
        }
        return toOut(issues.findById(issueId).orElseThrow(() -> ApiException.notFound("审核问题")));
    }

    /** 审核员取消问题（确认无需整改）。 */
    @Transactional
    public ReviewIssueOut cancel(AuthPrincipal principal, UUID issueId) {
        requireReviewer(principal);
        lockReviewing(principal, getIssue(issueId).taskId());
        String status = getIssue(issueId).status();
        if (!"open".equals(status) && !"fixed".equals(status)) {
            throw new ApiException(409, "ISSUE_STATE_INVALID", "此问题已处理");
        }
        issues.cancel(issueId, principal.id());
        return toOut(issues.findById(issueId).orElseThrow(() -> ApiException.notFound("审核问题")));
    }

    private ReviewIssueRow getIssue(UUID issueId) {
        return issues.findById(issueId).orElseThrow(() -> ApiException.notFound("审核问题"));
    }

    // ---------------- 内部工具 ----------------

    /** 通知任务负责人（assignee 优先，否则 owner）。 */
    private void notifyAssignee(TaskRow task, String message) {
        String assignee = task.assignee();
        UUID targetId = null;
        if (assignee != null && !assignee.isBlank()) {
            targetId = users.findByUsername(assignee).map(UserRow::id).orElse(null);
        }
        if (targetId == null) {
            targetId = task.ownerId();
        }
        notifications.insert(targetId, task.id(), "reject", message);
    }

    private ReviewIssueOut toOut(ReviewIssueRow r) {
        return new ReviewIssueOut(r.id(), r.taskId(), r.featureId(), List.of(r.lng(), r.lat()),
                r.version(), r.category(), r.comment(), r.status(), r.blocking(),
                r.fixNote(), r.fixedVersion(),
                brief(r.raisedById(), r.raisedBy()), r.raisedAt(),
                brief(r.fixedById(), r.fixedBy()), r.fixedAt(),
                brief(r.resolvedById(), r.resolvedBy()), r.resolvedAt(),
                r.source() == null ? "manual" : r.source(),
                r.severity() == null ? "warning" : r.severity(),
                r.ruleCode(), r.anchoredConfidence());
    }

    private static UserBrief brief(UUID id, String username) {
        return id == null ? null : new UserBrief(id, username);
    }

    private static String truncate(String text, int max) {
        if (text == null || text.length() <= max) {
            return text;
        }
        return text.substring(0, max) + "…";
    }
}
