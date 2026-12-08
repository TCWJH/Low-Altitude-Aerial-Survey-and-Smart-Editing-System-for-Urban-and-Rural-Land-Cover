package com.lailcs.service;

import com.lailcs.common.ApiException;
import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.ReviewRow;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.domain.Rows.UserRow;
import com.lailcs.dto.AuthDtos.PageResult;
import com.lailcs.dto.AuthDtos.ReviewRecordOut;
import com.lailcs.dto.AuthDtos.UserBrief;
import com.lailcs.dto.TaskDtos.ReviewIn;
import com.lailcs.dto.TaskDtos.SubmitIn;
import com.lailcs.dto.TaskDtos.TaskCreate;
import com.lailcs.dto.TaskDtos.TaskOut;
import com.lailcs.dto.TaskDtos.TaskPatch;
import com.lailcs.dto.TaskDtos.TrashTaskOut;
import com.lailcs.repo.ReviewIssueRepository;
import com.lailcs.repo.TaskRepository;
import com.lailcs.repo.UserRepository;
import com.lailcs.repo.VersionRepository;
import com.lailcs.security.AuthPrincipal;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** 任务业务：CRUD、权限、提交审核、审核。 */
@Service
public class TaskService {

    private final TaskRepository tasks;
    private final UserRepository users;
    private final VersionRepository versions;
    private final NotificationService notifications;
    private final ReviewIssueRepository reviewIssues;

    public TaskService(TaskRepository tasks, UserRepository users, VersionRepository versions,
                       NotificationService notifications, ReviewIssueRepository reviewIssues) {
        this.tasks = tasks;
        this.users = users;
        this.versions = versions;
        this.notifications = notifications;
        this.reviewIssues = reviewIssues;
    }

    // ---------------- 权限入口 ----------------

    /**
     * 调查员可查看自己创建和分配给自己的任务。审核员和管理员可查看全部。
     */
    public TaskRow getForView(AuthPrincipal principal, UUID taskId) {
        TaskRow task = tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务"));
        // 回收站里的任务对所有人都是 404：恢复入口只有回收站列表，避免"删了还能从老 URL 打开"
        requireNotDeleted(task);
        if (principal.canSeeAllTasks()) {
            return task;
        }
        if (!isParticipant(task, principal.id(), principal.username())) {
            throw ApiException.notFound("任务");
        }
        return task;
    }

    /** 已进回收站的任务一律当不存在处理（管理员也只能从回收站接口看到它）。 */
    private static void requireNotDeleted(TaskRow task) {
        if (task.deleted()) {
            throw ApiException.notFound("任务");
        }
    }

    public static boolean isParticipant(TaskRow task, UUID userId, String username) {
        return task.ownerId().equals(userId)
                || (task.assigneeId() != null ? task.assigneeId().equals(userId) : username.equals(task.assignee()));
    }

    /** 编辑成果：创建者、责任人、审核员或管理员。 */
    public TaskRow getForEdit(AuthPrincipal principal, UUID taskId, boolean lock) {
        TaskRow task = lock ? tasks.findByIdForUpdate(taskId).orElse(null) : tasks.findById(taskId).orElse(null);
        if (task == null) {
            throw ApiException.notFound("任务");
        }
        requireNotDeleted(task);
        boolean allowed = principal.canSeeAllTasks() || isParticipant(task, principal.id(), principal.username());
        if (!allowed) {
            throw ApiException.forbidden("无权编辑该任务");
        }
        return task;
    }

    public TaskRow getForParticipantAction(AuthPrincipal principal, UUID taskId) {
        TaskRow task = tasks.findByIdForUpdate(taskId).orElseThrow(() -> ApiException.notFound("任务"));
        requireNotDeleted(task);
        if (principal.isAdmin() || isParticipant(task, principal.id(), principal.username())) {
            return task;
        }
        if (principal.isReviewer()) {
            throw ApiException.forbidden("请由任务创建者或责任人执行该操作");
        }
        throw ApiException.notFound("任务");
    }

    /** owner 专属操作（改名、删除、提交审核）：surveyor 非本人 → 404，reviewer → 403。 */
    public TaskRow getForOwnerAction(AuthPrincipal principal, UUID taskId, boolean lock) {
        TaskRow task = lock ? tasks.findByIdForUpdate(taskId).orElse(null) : tasks.findById(taskId).orElse(null);
        if (task == null) {
            throw ApiException.notFound("任务");
        }
        requireNotDeleted(task);
        if (principal.isAdmin()) {
            return task;
        }
        if (task.ownerId().equals(principal.id())) {
            return task;
        }
        if (principal.isReviewer()) {
            throw ApiException.forbidden("只有任务创建者可以执行该操作");
        }
        throw ApiException.notFound("任务");
    }

    // ---------------- 用例 ----------------

    @Transactional
    public TaskOut create(AuthPrincipal principal, TaskCreate body) {
        String name = body.name() == null ? "" : body.name().trim();
        if (name.isEmpty()) {
            throw ApiException.validationError("任务名称不能为空", List.of(ApiException.fieldError("name", "不能为空")));
        }
        UserRow assignee = resolveAssignee(body.assignee());
        UUID id = UUID.randomUUID();
        try {
            tasks.insert(id, name, body.description(),
                    assignee == null ? null : assignee.username(),
                    assignee == null ? null : assignee.id(),
                    body.deadline(), principal.id());
        } catch (DataIntegrityViolationException e) {
            // 任务名在"未删除"范围内全局唯一（uq_tasks_name_active）
            throw ApiException.taskNameDuplicated();
        }
        notifyAssigned(principal, assignee, id, name);
        return toTaskOut(tasks.findById(id).orElseThrow(() -> ApiException.notFound("任务")));
    }

    public PageResult<TaskOut> list(AuthPrincipal principal, int page, int pageSize, String statusCsv,
                                    String keyword, Boolean mine, String sort, Boolean assigned) {
        List<String> statuses = new ArrayList<>();
        if (statusCsv != null && !statusCsv.isBlank()) {
            for (String s : statusCsv.split(",")) {
                if (!s.isBlank()) {
                    statuses.add(s.trim());
                }
            }
        }
        // surveyor 默认只看自己的；mine=true 任何人只看自己的；
        // [扩展] assigned=true 只看分配给我的（surveyor 也能看到别人建、指派给自己的任务）
        boolean onlyMine = Boolean.TRUE.equals(mine);
        boolean onlyAssigned = Boolean.TRUE.equals(assigned);
        UUID ownerFilter = onlyMine || (principal.isSurveyor() && !onlyAssigned) ? principal.id() : null;
        String assigneeFilter = onlyAssigned ? principal.username() : null;

        int safePage = Math.max(page, 1);
        int safeSize = Math.min(Math.max(pageSize, 1), 100);
        long total = tasks.count(ownerFilter, statuses, keyword, assigneeFilter, "active");
        List<TaskOut> items = tasks.list(ownerFilter, statuses, keyword, assigneeFilter, sort, "active",
                        (safePage - 1) * safeSize, safeSize)
                .stream().map(this::toTaskOut).toList();
        return new PageResult<>(items, total, safePage, safeSize);
    }

    /**
     * 回收站列表：默认只看自己删的；管理员可看全部。
     * 回收站里保留完整数据（多边形、版本、影像都还在），过期才物理清理。
     */
    public PageResult<TrashTaskOut> trash(AuthPrincipal principal, int page, int pageSize) {
        int safePage = Math.max(page, 1);
        int safeSize = Math.min(Math.max(pageSize, 1), 100);
        UUID ownerFilter = principal.isAdmin() ? null : principal.id();
        long total = tasks.count(ownerFilter, List.of(), null, null, "trash");
        List<TrashTaskOut> items = tasks.list(ownerFilter, List.of(), null, null, "created_at_desc", "trash",
                        (safePage - 1) * safeSize, safeSize)
                .stream()
                .map(t -> new TrashTaskOut(toTaskOut(t), t.deletedAt(), t.deleteReason(),
                        t.deletedBy() == null ? null : users.findById(t.deletedBy())
                                .map(u -> new UserBrief(u.id(), u.username())).orElse(null)))
                .toList();
        return new PageResult<>(items, total, safePage, safeSize);
    }

    public TaskOut get(AuthPrincipal principal, UUID taskId) {
        return toTaskOut(getForView(principal, taskId));
    }

    @Transactional
    public TaskOut patch(AuthPrincipal principal, UUID taskId, TaskPatch body) {
        TaskRow task = getForOwnerAction(principal, taskId, true);
        TaskState.ensureAction(task, "patch_task");

        Map<String, Object> fields = new LinkedHashMap<>();
        if (body.name() != null) {
            String name = body.name().trim();
            if (name.isEmpty()) {
                throw ApiException.validationError("任务名称不能为空", List.of(ApiException.fieldError("name", "不能为空")));
            }
            fields.put("name", name);
        }
        if (body.description() != null) {
            fields.put("description", body.description());
        }
        if (body.assignee() != null) {
            UserRow assignee = resolveAssignee(body.assignee());
            fields.put("assignee", assignee == null ? null : assignee.username());
            // assignee_id 才是外键真身：只写显示名会在用户改名后对不上
            fields.put("assignee_id", assignee == null ? null : assignee.id().toString());
            String oldName = task.assignee();
            String newName = assignee == null ? null : assignee.username();
            if (newName == null || !newName.equals(oldName)) {
                notifyAssigned(principal, assignee, taskId, task.name());
            }
        }
        if (body.deadline() != null) {
            fields.put("deadline", body.deadline());
        }
        try {
            tasks.updateFields(taskId, fields);
        } catch (DataIntegrityViolationException e) {
            throw ApiException.taskNameDuplicated();
        }
        return toTaskOut(tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务")));
    }

    /**
     * 删除 = 进回收站（软删除）。数据、版本、影像全部保留，30 天内可恢复。
     *
     * <p>审核通过（done）的任务不允许删除：成果已交付，只能归档冻结。这是为了防止
     * "一个误点把验收成果删掉" —— 原来这里是 {@code DELETE FROM tasks}，外键 CASCADE 会把
     * 多边形、版本链、影像一起抹掉，且无法撤销。</p>
     *
     * @return 任务名，controller 用它重命名磁盘目录
     */
    @Transactional
    public String delete(AuthPrincipal principal, UUID taskId, String reason) {
        TaskRow task = getForOwnerAction(principal, taskId, true);
        if (TaskState.DONE.equals(task.status())) {
            throw ApiException.validationError("任务已审核通过，成果不允许删除；如需下架请使用归档",
                    List.of(ApiException.fieldError("status", "done 的任务只能归档")));
        }
        TaskState.ensureAction(task, "delete_task");
        tasks.softDelete(taskId, principal.id(), reason == null || reason.isBlank() ? null : reason.trim());
        return task.name();
    }

    /** 从回收站恢复；同名的活动任务已存在时 409（名字唯一索引拦下）。 */
    @Transactional
    public TaskOut restore(AuthPrincipal principal, UUID taskId) {
        TaskRow task = tasks.findById(taskId).orElse(null);
        if (task == null) {
            throw ApiException.notFound("任务");
        }
        if (!task.deleted()) {
            throw ApiException.validationError("该任务不在回收站中", null);
        }
        if (!principal.isAdmin() && !task.ownerId().equals(principal.id())) {
            throw ApiException.forbidden("只有任务创建者或管理员可以恢复");
        }
        try {
            tasks.restore(taskId);
        } catch (DataIntegrityViolationException e) {
            throw ApiException.taskNameDuplicated();
        }
        return toTaskOut(tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务")));
    }

    /** 归档：done 的任务冻结成果，不再出现在默认列表，但数据完整可查。 */
    @Transactional
    public TaskOut archive(AuthPrincipal principal, UUID taskId) {
        TaskRow task = getForOwnerAction(principal, taskId, true);
        TaskState.ensureAction(task, "archive_task");
        tasks.archive(taskId, principal.id());
        return toTaskOut(tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务")));
    }

    @Transactional
    public TaskOut unarchive(AuthPrincipal principal, UUID taskId) {
        TaskRow task = getForOwnerAction(principal, taskId, true);
        if (!task.archived()) {
            throw ApiException.validationError("该任务未归档", null);
        }
        TaskState.ensureAction(task, "unarchive_task");
        tasks.unarchive(taskId);
        return toTaskOut(tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务")));
    }

    /**
     * 提交审核：状态不变（仍在 reviewing），版本号也不变 —— 只写一条 reviews 审计。
     * 这是契约 §4.5 的硬要求：审核结论与提交动作不属于"内容变更"。
     */
    @Transactional
    public TaskOut submit(AuthPrincipal principal, UUID taskId, SubmitIn body) {
        TaskRow task = getForParticipantAction(principal, taskId);
        TaskState.ensureAction(task, "review");
        String comment = body == null ? null : body.comment();
        versions.insertReview(taskId, task.currentVersion(), "submit", comment, principal.id());
        return toTaskOut(tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务")));
    }

    /** 审核：approve → done；reject 留在 reviewing 且必须写意见。 */
    @Transactional
    public TaskOut review(AuthPrincipal principal, UUID taskId, ReviewIn body) {
        if (!principal.canSeeAllTasks()) {
            throw ApiException.forbidden("只有审核员或管理员可以审核");
        }
        TaskRow task = tasks.findByIdForUpdate(taskId).orElseThrow(() -> ApiException.notFound("任务"));
        TaskState.ensureAction(task, "review");

        String action = body.action();
        if ("reject".equals(action) && (body.comment() == null || body.comment().isBlank())) {
            throw ApiException.validationError("驳回必须填写意见",
                    List.of(ApiException.fieldError("comment", "驳回必须填写意见")));
        }
        // [扩展] 阻断型审核问题未清零时不能通过（见契约 §4.10）
        if ("approve".equals(action)) {
            long unresolved = reviewIssues.countBlockingUnresolved(taskId);
            if (unresolved > 0) {
                throw ApiException.validationError(
                        "存在 " + unresolved + " 个未解决的审核问题，全部解决后才能通过", null);
            }
        }
        versions.insertReview(taskId, task.currentVersion(), action, body.comment(), principal.id());
        if ("approve".equals(action)) {
            transition(task, TaskState.DONE);
        }
        String message = "approve".equals(action)
                ? "任务「" + task.name() + "」已通过审核"
                : "任务「" + task.name() + "」被驳回：" + truncate(body.comment(), 200);
        if (!task.ownerId().equals(principal.id())) {
            notifications.notify(task.ownerId(), taskId, action, message);
        }
        if (task.assigneeId() != null) {
            users.findById(task.assigneeId()).filter(UserRow::active).map(UserRow::id)
                    .filter(id -> !id.equals(task.ownerId()) && !id.equals(principal.id()))
                    .ifPresent(id -> notifications.notify(id, taskId, action, message));
        } else if (task.assignee() != null) {
            users.findByUsername(task.assignee()).filter(UserRow::active).map(UserRow::id)
                    .filter(id -> !id.equals(task.ownerId()) && !id.equals(principal.id()))
                    .ifPresent(id -> notifications.notify(id, taskId, action, message));
        }
        return toTaskOut(tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务")));
    }

    // ---------------- 内部工具 ----------------

    /**
     * [扩展] assignee 必须是系统内活跃用户（按 username 精确匹配），并解析出真实用户行。
     * 空白视为"未分配"返回 null；不是系统用户返回 422。
     *
     * <p>返回整行而不是字符串，是因为写入时必须同时落 {@code assignee}（显示名）和
     * {@code assignee_id}（外键）—— 只存名字的话，用户一改名，指派关系就悬空了。</p>
     */
    private UserRow resolveAssignee(String assignee) {
        if (assignee == null) {
            return null;
        }
        String trimmed = assignee.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        return users.findByUsername(trimmed)
                .filter(UserRow::active)
                .orElseThrow(() -> ApiException.validationError("分配人不存在或已停用",
                        List.of(ApiException.fieldError("assignee", "用户「" + trimmed + "」不存在或已停用"))));
    }

    /** 分配后通知被分配人（自己分配给自己不打扰）。 */
    private void notifyAssigned(AuthPrincipal principal, UserRow assignee, UUID taskId, String taskName) {
        if (assignee == null || assignee.username().equals(principal.username())) {
            return;
        }
        notifications.notify(assignee.id(), taskId, "assign", "任务「" + taskName + "」已分配给你");
    }

    private static String truncate(String text, int max) {
        if (text == null || text.length() <= max) {
            return text;
        }
        return text.substring(0, max) + "…";
    }

    /** 统一的状态流转入口：非法流转 → 409 TASK_STATE_INVALID。 */
    public void transition(TaskRow task, String to) {
        if (!TaskState.canTransition(task.status(), to)) {
            throw ApiException.stateInvalid(task.status());
        }
        tasks.updateStatus(task.id(), to);
    }

    public TaskOut toTaskOut(TaskRow task) {
        UserBrief owner = users.findById(task.ownerId())
                .map(u -> new UserBrief(u.id(), u.username()))
                .orElse(null);
        long imageCount = tasks.countImages(task.id());
        List<Double> bbox = task.minLon() == null ? null
                : List.of(task.minLon(), task.minLat(), task.maxLon(), task.maxLat());
        ReviewRecordOut lastReview = versions.lastReview(task.id()).map(this::toReviewRecord).orElse(null);
        return new TaskOut(task.id(), task.name(), task.description(), task.assignee(), task.assigneeId(),
                task.deadline(), task.status(), owner, task.currentVersion(), (int) imageCount, bbox, lastReview,
                task.createdAt(), task.updatedAt(), task.deletedAt(), task.archivedAt());
    }

    private ReviewRecordOut toReviewRecord(ReviewRow r) {
        UserBrief by = r.userId() == null ? null : new UserBrief(r.userId(), r.username());
        return new ReviewRecordOut(r.action(), r.comment(), by, r.createdAt());
    }
}
