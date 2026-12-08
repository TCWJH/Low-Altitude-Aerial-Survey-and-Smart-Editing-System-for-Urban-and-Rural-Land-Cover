package com.lailcs.web;

import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.PolygonDtos.PolygonCollection;
import com.lailcs.dto.PolygonDtos.RestoreIn;
import com.lailcs.dto.PolygonDtos.RestoreOut;
import com.lailcs.dto.PolygonDtos.VersionList;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.PolygonService;
import com.lailcs.service.TaskService;
import com.lailcs.service.VersionService;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/** 契约 §4.5 的版本相关四个接口：时间线、指定版本快照、回退。 */
@RestController
@RequestMapping("/api/v1/tasks/{taskId}/versions")
public class VersionController {

    private final VersionService versions;
    private final PolygonService polygons;
    private final TaskService tasks;

    public VersionController(VersionService versions, PolygonService polygons, TaskService tasks) {
        this.versions = versions;
        this.polygons = polygons;
        this.tasks = tasks;
    }

    @GetMapping
    public VersionList list(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        tasks.getForView(principal, taskId);
        return versions.list(taskId);
    }

    /** 等价于 GET /polygons?version=v（契约要求两者返回同一份数据）。 */
    @GetMapping("/{version}")
    public PolygonCollection get(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                                 @PathVariable int version) {
        TaskRow task = tasks.getForView(principal, taskId);
        TaskState.ensureAction(task, "read_result");
        if (version < 1 || version > task.currentVersion()) {
            throw com.lailcs.common.ApiException.validationError("请选择任务已有的成果版本", null);
        }
        return polygons.list(taskId, version, null, null);
    }

    @org.springframework.transaction.annotation.Transactional
    @PostMapping("/{version}/restore")
    public RestoreOut restore(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                              @PathVariable int version, @Valid @RequestBody RestoreIn body) {
        TaskRow task = tasks.getForEdit(principal, taskId, true);
        TaskState.ensureAction(task, "edit_polygon");
        int newVersion = polygons.restore(taskId, version, body, principal.id());
        return new RestoreOut(newVersion);
    }
}
