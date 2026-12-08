package com.lailcs.web;

import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.AuthDtos.PageResult;
import com.lailcs.dto.TaskDtos.ReviewIn;
import com.lailcs.dto.TaskDtos.SubmitIn;
import com.lailcs.dto.TaskDtos.TaskCreate;
import com.lailcs.dto.TaskDtos.TaskOut;
import com.lailcs.dto.TaskDtos.TaskPatch;
import com.lailcs.dto.TaskDtos.TrashTaskOut;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.TaskService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/** 契约 §4.2：任务的增删改查 + 提交审核 + 审核（删除是软删除，见 {@code db/09-hardening.sql}）。 */
@RestController
@RequestMapping("/api/v1/tasks")
public class TaskController {

    private final TaskService tasks;

    public TaskController(TaskService tasks) {
        this.tasks = tasks;
    }

    @GetMapping
    public PageResult<TaskOut> list(@CurrentUser AuthPrincipal principal,
                                    @RequestParam(defaultValue = "1") int page,
                                    @RequestParam(name = "page_size", defaultValue = "20") int pageSize,
                                    @RequestParam(name = "status", required = false) String status,
                                    @RequestParam(required = false) String keyword,
                                    @RequestParam(required = false) Boolean mine,
                                    @RequestParam(required = false) String sort,
                                    @RequestParam(required = false) Boolean assigned) {
        return tasks.list(principal, page, pageSize, status, keyword, mine, sort, assigned);
    }

    @PostMapping
    public ResponseEntity<TaskOut> create(@CurrentUser AuthPrincipal principal,
                                          @Valid @RequestBody TaskCreate body) {
        return ResponseEntity.status(HttpStatus.CREATED).body(tasks.create(principal, body));
    }

    @GetMapping("/{taskId}")
    public TaskOut get(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        return tasks.get(principal, taskId);
    }

    @PatchMapping("/{taskId}")
    public TaskOut patch(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                         @RequestBody TaskPatch body) {
        return tasks.patch(principal, taskId, body);
    }

    /**
     * 删除 = 进回收站（软删除），不删数据也不删文件：30 天内可在回收站里恢复。
     *
     * <p>早期版本这里是硬删除（{@code DELETE FROM tasks} + 外键 CASCADE），一个误点就把
     * 版本链和影像一起抹掉且无法撤销 —— 对交付型系统来说风险太大，故改为软删除。</p>
     */
    @DeleteMapping("/{taskId}")
    public ResponseEntity<Void> delete(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                                       @RequestParam(name = "reason", required = false) String reason) {
        tasks.delete(principal, taskId, reason);
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }

    /** 回收站列表（默认只看自己删的，管理员看全部）。 */
    @GetMapping("/trash")
    public PageResult<TrashTaskOut> trash(@CurrentUser AuthPrincipal principal,
                                          @RequestParam(defaultValue = "1") int page,
                                          @RequestParam(name = "page_size", defaultValue = "20") int pageSize) {
        return tasks.trash(principal, page, pageSize);
    }

    /** 从回收站恢复。 */
    @PostMapping("/{taskId}/restore")
    public TaskOut restore(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        return tasks.restore(principal, taskId);
    }

    /** 归档：审核通过（done）的成果冻结，不删除、不再出现在默认列表。 */
    @PostMapping("/{taskId}/archive")
    public TaskOut archive(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        return tasks.archive(principal, taskId);
    }

    /** 取消归档（成果要返工时用）。 */
    @PostMapping("/{taskId}/unarchive")
    public TaskOut unarchive(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        return tasks.unarchive(principal, taskId);
    }

    /** 提交审核：只写 reviews 审计，版本号不变。 */
    @PostMapping("/{taskId}/submit")
    public TaskOut submit(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                          @RequestBody(required = false) SubmitIn body) {
        return tasks.submit(principal, taskId, body == null ? new SubmitIn(null) : body);
    }

    /** 审核：approve → done；reject 停 reviewing 且 comment 必填。 */
    @PostMapping("/{taskId}/review")
    public TaskOut review(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                          @Valid @RequestBody ReviewIn body) {
        return tasks.review(principal, taskId, body);
    }
}
