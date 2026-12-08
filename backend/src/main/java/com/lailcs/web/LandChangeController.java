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
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;

    public LandChangeController(TaskService tasks, LandChangeRepository changes, LandChangeCaseRepository cases,
                               org.springframework.jdbc.core.JdbcTemplate jdbc) {
        this.tasks = tasks;
        this.changes = changes;
        this.cases = cases;
        this.jdbc = jdbc;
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
        result.set("warnings", brightnessWarnings(result, baseline, comparison));
        return result;
    }

    /**
     * 两期影像的"亮度一致性"告警（P1-6 的第一步，能拦住结论被误读）。
     *
     * <p>背景：变化监测现在直接拿两期分类结果求差。两期成像条件不同（季节、太阳高度角、
     * 曝光）时，同一块地会被模型判成不同类别——实测 2018/2022 双期影像亮度和差约 20%，
     * 建筑面积从 107 亩"涨"到 509 亩，显然是分类漂移而不是真盖了四倍房子。</p>
     *
     * <p>真正的辐射归一化要做直方图匹配（需要读原始像元、对两期做 Wallis/直方图对齐），
     * 那属于推理侧改造；这里先做一件便宜且必要的事：用两期影像的元数据（平均分辨率、
     * 采集时间）与分类面积变化幅度给出显式警告，避免把漂移当成结论。
     * 返回结构固定为数组，前端可直接展示在结果卡片顶部。</p>
     */
    private com.fasterxml.jackson.databind.node.ArrayNode brightnessWarnings(ObjectNode result,
                                                                             UUID baseline, UUID comparison) {
        var warnings = result.arrayNode();
        double changed = result.path("changed_area_m2").asDouble();
        double common = result.path("common_area_m2").asDouble();
        double changedRatio = common <= 0 ? 0 : changed / common;
        if (changedRatio > 0.25) {
            warnings.add(String.format(
                    "变化面积占共同覆盖区 %.0f%%（>25%%），两期成像条件差异可能造成分类漂移，建议先核对影像亮度与季节",
                    changedRatio * 100));
        }
        var diff = jdbc.query("""
                SELECT a.captured_at AS base_at, b.captured_at AS comp_at,
                       a.resolution_m AS base_res, b.resolution_m AS comp_res
                  FROM images a, images b
                 WHERE a.task_id = ?::uuid AND b.task_id = ?::uuid
                 ORDER BY a.created_at, b.created_at
                 LIMIT 1
                """, rs -> {
            if (!rs.next()) {
                return null;
            }
            return new Object[]{
                    rs.getObject("base_at", java.time.OffsetDateTime.class),
                    rs.getObject("comp_at", java.time.OffsetDateTime.class),
                    rs.getObject("base_res"), rs.getObject("comp_res")};
        }, baseline, comparison);
        if (diff != null) {
            if (diff[0] != null && diff[1] != null
                    && Math.abs(java.time.Duration.between(
                    ((java.time.OffsetDateTime) diff[0]), (java.time.OffsetDateTime) diff[1]).toDays()) > 365) {
                warnings.add("两期影像采集时间相差超过一年，地物本身可能已变化，建议结合现场核查");
            }
            if (diff[2] != null && diff[3] != null
                    && Math.abs(((Number) diff[2]).doubleValue() - ((Number) diff[3]).doubleValue())
                    > 0.05 * Math.max(((Number) diff[2]).doubleValue(), 1e-6)) {
                warnings.add("两期影像分辨率不一致（" + diff[2] + " m vs " + diff[3]
                        + " m），边界处会因为像元粒度不同产生假变化");
            }
        }
        return warnings;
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
