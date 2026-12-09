package com.lailcs.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.lailcs.common.ApiException;
import com.lailcs.common.TaskState;
import com.lailcs.dto.TaskDtos.TaskOut;
import com.lailcs.repo.ImageRepository;
import com.lailcs.repo.PolygonRepository;
import com.lailcs.repo.SurveyAreaRepository;
import com.lailcs.repo.SurveyAreaRepository.Boundary;
import com.lailcs.repo.SurveyAreaRepository.Quality;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.PolygonService;
import com.lailcs.service.TaskService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import org.locationtech.jts.io.WKTWriter;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.util.UUID;

@RestController
@RequestMapping("/api/v1/tasks/{taskId}")
public class SurveyToolsController {
    public record SaveBoundary(@NotNull @Min(0) Integer baseRevision, @NotNull JsonNode geometry) {}

    private final TaskService tasks;
    private final PolygonService polygons;
    private final ImageRepository images;
    private final PolygonRepository versions;
    private final SurveyAreaRepository areas;

    public SurveyToolsController(TaskService tasks, PolygonService polygons, ImageRepository images,
                                 PolygonRepository versions, SurveyAreaRepository areas) {
        this.tasks = tasks;
        this.polygons = polygons;
        this.images = images;
        this.versions = versions;
        this.areas = areas;
    }

    @PostMapping("/manual")
    @Transactional
    public TaskOut startManual(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        var task = tasks.getForParticipantAction(principal, taskId);
        if (!principal.isSurveyor()) throw ApiException.forbidden("请由任务调查员开始人工绘图");
        TaskState.ensureAction(task, "start_manual");
        if (images.listByTask(taskId).isEmpty() || task.currentVersion() != 0) {
            throw ApiException.stateInvalid(task.status());
        }
        tasks.transition(task, TaskState.REVIEWING);
        versions.commit(taskId, 0, "create", "开始人工绘图，建立空白底版", principal.id(), "[]");
        return tasks.get(principal, taskId);
    }

    @GetMapping("/survey-area")
    public Boundary boundary(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        tasks.getForView(principal, taskId);
        return areas.latest(taskId);
    }

    @PutMapping("/survey-area")
    @Transactional
    public Boundary save(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                         @Valid @RequestBody SaveBoundary input) {
        var task = tasks.getForParticipantAction(principal, taskId);
        if (!principal.isSurveyor()) throw ApiException.forbidden("请由任务调查员保存范围");
        if (TaskState.DONE.equals(task.status()) || TaskState.INFERRING.equals(task.status())) {
            throw ApiException.stateInvalid(task.status());
        }
        int revision = areas.latest(taskId).revision();
        if (input.baseRevision() != revision) {
            throw new ApiException(409, "SCOPE_CONFLICT", "调查范围已更新，请重新载入后再保存", null);
        }
        var geometry = polygons.validate(input.geometry());
        try {
            areas.insert(taskId, revision + 1, new WKTWriter(2).write(geometry), principal.id());
        } catch (org.springframework.dao.DuplicateKeyException race) {
            // 两个调查员同时保存：都读到 revision N，都插 N+1，唯一键只放行一个。
            // 不接住就是 500；接住转成和 baseRevision 过期一样的 409，前端本来就会提示重载。
            throw new ApiException(409, "SCOPE_CONFLICT", "调查范围刚被其他人更新，请重新载入后再保存", null);
        }
        return areas.latest(taskId);
    }

    @GetMapping("/survey-area/quality")
    public Quality quality(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                           @RequestParam(required = false) Integer version,
                           @RequestParam(required = false) Integer revision) {
        var task = tasks.getForView(principal, taskId);
        TaskState.ensureAction(task, "read_result");
        int selected = version == null ? task.currentVersion() : version;
        var latest = areas.latest(taskId);
        if (latest.revision() == 0) {
            throw new ApiException(409, "SCOPE_REQUIRED", "请先保存独立调查范围再运行质检", null);
        }
        int boundaryRevision = revision == null ? latest.revision() : revision;
        if (selected < 1 || selected > task.currentVersion() || boundaryRevision < 1 || boundaryRevision > latest.revision()) {
            throw ApiException.validationError("所选图斑版本或范围修订不存在", null);
        }
        return areas.check(taskId, selected, boundaryRevision);
    }
}
