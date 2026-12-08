package com.lailcs.web;

import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.AuthDtos.PageResult;
import com.lailcs.dto.TaskDtos.ReviewIn;
import com.lailcs.dto.TaskDtos.SubmitIn;
import com.lailcs.dto.TaskDtos.TaskCreate;
import com.lailcs.dto.TaskDtos.TaskOut;
import com.lailcs.dto.TaskDtos.TaskPatch;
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

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

/** 契约 §4.2：任务的增删改查 + 提交审核 + 审核。 */
@RestController
@RequestMapping("/api/v1/tasks")
public class TaskController {

    private final TaskService tasks;
    private final AppProperties props;

    public TaskController(TaskService tasks, AppProperties props) {
        this.tasks = tasks;
        this.props = props;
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

    @DeleteMapping("/{taskId}")
    public ResponseEntity<Void> delete(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        tasks.delete(principal, taskId);
        // 事务已经提交，再删磁盘文件；删不掉只记日志，不阻塞 204
        deleteTaskDirs(taskId);
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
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

    private void deleteTaskDirs(UUID taskId) {
        for (String root : new String[]{props.getUploadDir(), props.getPreviewDir(), props.getResultDir()}) {
            Path dir = Path.of(root, taskId.toString());
            try (var walk = Files.walk(dir)) {
                walk.sorted(java.util.Comparator.reverseOrder()).forEach(p -> {
                    try {
                        Files.deleteIfExists(p);
                    } catch (IOException ignored) {
                        // 尽力而为
                    }
                });
            } catch (IOException ignored) {
                // 目录本来就不存在
            }
        }
    }
}
