package com.lailcs.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.common.TaskState;
import com.lailcs.dto.AuthDtos.PageResult;
import com.lailcs.repo.LandChangeCaseRepository;
import com.lailcs.repo.LandChangeRepository;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.TaskService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/api/v1/land-changes")
public class LandChangeController {
    private final TaskService tasks;
    private final LandChangeRepository changes;
    private final LandChangeCaseRepository cases;

    public LandChangeController(TaskService tasks, LandChangeRepository changes, LandChangeCaseRepository cases) {
        this.tasks = tasks;
        this.changes = changes;
        this.cases = cases;
    }

    public record SaveCaseIn(@NotBlank @Size(max = 100) String title,
                             @NotNull UUID baselineTaskId, @NotNull UUID comparisonTaskId,
                             @NotNull @Min(1) Integer baselineVersion,
                             @NotNull @Min(1) Integer comparisonVersion,
                             @NotNull @Min(0) Integer baselineScopeRevision,
                             @NotNull @Min(0) Integer comparisonScopeRevision,
                             @NotNull Double minAreaM2) {}

    @GetMapping
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public JsonNode compare(@CurrentUser AuthPrincipal principal,
                            @RequestParam("baseline_task_id") UUID baseline,
                            @RequestParam("comparison_task_id") UUID comparison,
                            @RequestParam(name = "baseline_version", required = false) Integer baselineVersion,
                            @RequestParam(name = "comparison_version", required = false) Integer comparisonVersion,
                            @RequestParam(name = "min_area_m2", defaultValue = "50") double minArea) {
        return calculate(principal, baseline, comparison, baselineVersion, comparisonVersion,
                null, null, minArea);
    }

    @GetMapping("/cases")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PageResult<LandChangeCaseRepository.Summary> listCases(
            @CurrentUser AuthPrincipal principal,
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(name = "page_size", defaultValue = "8") int pageSize) {
        return cases.list(principal, Math.max(1, page), Math.max(1, Math.min(pageSize, 50)));
    }

    @GetMapping("/cases/{id}")
    public LandChangeCaseRepository.Detail getCase(@CurrentUser AuthPrincipal principal, @PathVariable UUID id) {
        return cases.get(principal, id);
    }

    @PostMapping("/cases")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional(isolation = Isolation.REPEATABLE_READ)
    public LandChangeCaseRepository.Detail saveCase(@CurrentUser AuthPrincipal principal,
                                                    @Valid @RequestBody SaveCaseIn input) {
        var snapshot = calculate(principal, input.baselineTaskId(), input.comparisonTaskId(),
                input.baselineVersion(), input.comparisonVersion(), input.baselineScopeRevision(),
                input.comparisonScopeRevision(), input.minAreaM2());
        UUID id = UUID.randomUUID();
        cases.insert(id, input.title().strip(), input.baselineTaskId(), input.comparisonTaskId(),
                snapshot, principal.id());
        return cases.get(principal, id);
    }

    private ObjectNode calculate(AuthPrincipal principal, UUID baseline, UUID comparison,
                                 Integer baselineVersion, Integer comparisonVersion,
                                 Integer baselineRevision, Integer comparisonRevision, double minArea) {
        if (baseline.equals(comparison)) {
            throw ApiException.validationError("请选择两期独立调查任务", null);
        }
        if (!Double.isFinite(minArea) || minArea < 1 || minArea > 1000000) {
            throw ApiException.validationError("最小巡查地块面积须为 1–1,000,000 平方米", null);
        }
        int first = version(principal, baseline, baselineVersion);
        int second = version(principal, comparison, comparisonVersion);
        var output = changes.compare(baseline, first, comparison, second,
                baselineRevision, comparisonRevision, minArea);
        if ((baselineRevision != null && output.path("baseline_scope_revision").asInt(-1) != baselineRevision)
                || (comparisonRevision != null && output.path("comparison_scope_revision").asInt(-1) != comparisonRevision)) {
            throw ApiException.validationError("所选任务的调查范围修订不存在", null);
        }
        if (output.path("common_area_m2").asDouble() < 1) {
            throw ApiException.validationError("两期影像和保存的调查边界没有共同覆盖区域", null);
        }
        var result = (ObjectNode) output;
        result.put("baseline_version", first);
        result.put("comparison_version", second);
        result.put("min_area_m2", minArea);
        return result;
    }

    private int version(AuthPrincipal principal, UUID taskId, Integer requested) {
        var task = tasks.getForView(principal, taskId);
        TaskState.ensureAction(task, "read_result");
        int version = requested == null ? task.currentVersion() : requested;
        if (version < 1 || version > task.currentVersion()) {
            throw ApiException.validationError("所选任务版本不存在", null);
        }
        return version;
    }
}
