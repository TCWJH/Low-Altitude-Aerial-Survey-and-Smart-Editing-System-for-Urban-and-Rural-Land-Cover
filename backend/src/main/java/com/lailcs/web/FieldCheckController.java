package com.lailcs.web;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.lailcs.common.ApiException;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.AuthDtos.UserBrief;
import com.lailcs.repo.FieldCheckRepository;
import com.lailcs.repo.FieldCheckRepository.Check;
import com.lailcs.repo.FieldCheckRepository.Event;
import com.lailcs.repo.TaskRepository;
import com.lailcs.repo.UserRepository;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.NotificationService;
import com.lailcs.service.TaskService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1")
public class FieldCheckController {
    private static final String TASK_CHECKS = "/tasks/{taskId}/field-checks";

    public record Create(@NotBlank @Size(max = 100) String title,
                         @NotNull @Size(min = 2, max = 2) List<@NotNull Double> point,
                         @NotNull @Pattern(regexp = "land_change|farmland|water|built_up|other") String category,
                         @NotNull @Pattern(regexp = "normal|high") String priority,
                         @NotNull @Size(max = 1000) String detail,
                         @Min(0) Integer taskVersion, UUID assigneeId, LocalDate dueDate) {}
    public record Update(@NotNull @Min(1) Integer baseRevision,
                         @NotNull @Pattern(regexp = "pending|confirmed|dismissed") String status,
                         @Size(max = 1000) String conclusion) {}
    public record Dispatch(@NotNull @Min(1) Integer baseRevision,
                           @JsonProperty(value = "assignee_id", required = true) UUID assigneeId,
                           @JsonProperty(value = "due_date", required = true) LocalDate dueDate) {}

    private final TaskService tasks;
    private final FieldCheckRepository checks;
    private final TaskRepository taskRows;
    private final UserRepository users;
    private final NotificationService notifications;

    public FieldCheckController(TaskService tasks, FieldCheckRepository checks, TaskRepository taskRows,
                                UserRepository users, NotificationService notifications) {
        this.tasks = tasks;
        this.checks = checks;
        this.taskRows = taskRows;
        this.users = users;
        this.notifications = notifications;
    }

    @GetMapping("/field-dispatch/assigned")
    public List<Check> assigned(@CurrentUser AuthPrincipal principal) {
        return checks.assignedTo(principal.id());
    }

    @GetMapping("/field-dispatch/surveyors")
    public List<UserBrief> surveyors(@CurrentUser AuthPrincipal principal) {
        return users.activeUsers().stream().filter(user -> "surveyor".equals(user.role()))
                .map(user -> new UserBrief(user.id(), user.username())).toList();
    }

    @GetMapping(TASK_CHECKS)
    public List<Check> list(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        tasks.getForView(principal, taskId);
        return checks.list(taskId);
    }

    @PostMapping(TASK_CHECKS)
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    public Check create(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                        @Valid @RequestBody Create body) {
        var task = tasks.getForEdit(principal, taskId, true);
        double lng = body.point().get(0);
        double lat = body.point().get(1);
        if (!Double.isFinite(lng) || !Double.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90) {
            throw ApiException.validationError("巡查位置需要有效的 [经度, 纬度]", null);
        }
        String title = body.title().strip();
        int version = body.taskVersion() == null ? task.currentVersion() : body.taskVersion();
        if (version > task.currentVersion()) {
            throw ApiException.validationError("巡查来源版本不存在", null);
        }
        if ("land_change".equals(body.category())) {
            var previous = checks.findCandidate(taskId, version, title, lng, lat);
            if (previous.isPresent()) {
                return previous.get();
            }
        }
        validateDueDate(body.dueDate());
        validateAssignee(body.assigneeId());
        UUID id = UUID.randomUUID();
        if (checks.insert(id, taskId, version, lng, lat, title, body.category(),
                body.priority(), body.detail().strip(), principal.id(), body.assigneeId(), body.dueDate()) == 0) {
            throw ApiException.validationError("请将巡查点放在任务已上传的影像范围内", null);
        }
        checks.record(id, principal.id());
        notifyAssignment(principal, body.assigneeId(), title);
        return find(taskId, id);
    }

    @PatchMapping(TASK_CHECKS + "/{id}/dispatch")
    @Transactional
    public Check dispatch(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId, @PathVariable UUID id,
                          @Valid @RequestBody Dispatch body) {
        tasks.getForEdit(principal, taskId, true);
        var current = find(taskId, id);
        if (current.revision() != body.baseRevision()) throw ApiException.versionConflict();
        boolean changedAssignee = !Objects.equals(current.assigneeId(), body.assigneeId());
        if (!changedAssignee && Objects.equals(current.dueDate(), body.dueDate())) {
            return current;
        }
        validateDueDate(body.dueDate());
        if (changedAssignee) validateAssignee(body.assigneeId());
        if (checks.setDispatch(id, taskId, body.baseRevision(), body.assigneeId(), body.dueDate(), principal.id()) == 0) {
            throw ApiException.versionConflict();
        }
        checks.record(id, principal.id());
        if (changedAssignee) notifyAssignment(principal, body.assigneeId(), current.title());
        return find(taskId, id);
    }

    @PatchMapping(TASK_CHECKS + "/{id}")
    @Transactional
    public Check update(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId, @PathVariable UUID id,
                        @Valid @RequestBody Update body) {
        var task = taskRows.findByIdForUpdate(taskId).orElseThrow(() -> ApiException.notFound("任务"));
        var current = find(taskId, id);
        requireCheckAccess(principal, task, current);
        if (current.revision() != body.baseRevision()) throw ApiException.versionConflict();
        String note = body.conclusion() == null ? "" : body.conclusion().strip();
        if (note.isEmpty() && !"pending".equals(body.status())) {
            throw ApiException.validationError("请填写现场核查结论", null);
        }
        if (current.status().equals(body.status()) && Objects.equals(current.conclusion(), note)) {
            return current;
        }
        if (checks.update(id, taskId, body.baseRevision(), body.status(), note, principal.id()) == 0) {
            throw ApiException.versionConflict();
        }
        checks.record(id, principal.id());
        return find(taskId, id);
    }

    @GetMapping(TASK_CHECKS + "/{id}/history")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<Event> history(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId, @PathVariable UUID id) {
        var task = taskRows.findById(taskId).orElseThrow(() -> ApiException.notFound("任务"));
        requireCheckAccess(principal, task, find(taskId, id));
        return checks.history(id);
    }

    private static void requireCheckAccess(AuthPrincipal principal, TaskRow task, Check current) {
        if (!principal.canSeeAllTasks() && !TaskService.isParticipant(task, principal.id(), principal.username())
                && !principal.id().equals(current.assigneeId())) {
            throw ApiException.notFound("巡查点");
        }
    }

    private static void validateDueDate(LocalDate dueDate) {
        if (dueDate != null && (dueDate.getYear() < 1 || dueDate.getYear() > 9999)) {
            throw ApiException.validationError("截止日期超出支持的日期范围", null);
        }
    }

    private void validateAssignee(UUID assigneeId) {
        if (assigneeId != null && users.findById(assigneeId)
                .filter(user -> user.active() && "surveyor".equals(user.role())).isEmpty()) {
            throw ApiException.validationError("请选择启用中的调查员", null);
        }
    }

    private void notifyAssignment(AuthPrincipal actor, UUID assignee, String title) {
        if (assignee != null && !assignee.equals(actor.id())) {
            notifications.notify(assignee, null, "assign", "已分派外业巡查「" + title + "」。可从外业巡查的“分派给我”查看。");
        }
    }

    private Check find(UUID taskId, UUID id) {
        return checks.find(taskId, id).orElseThrow(() -> ApiException.notFound("巡查点"));
    }
}
