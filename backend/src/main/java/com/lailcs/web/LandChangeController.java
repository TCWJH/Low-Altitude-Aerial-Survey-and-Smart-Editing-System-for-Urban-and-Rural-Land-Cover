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
    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(LandChangeController.class);

    private final TaskService tasks;
    private final LandChangeRepository changes;
    private final LandChangeCaseRepository cases;
    private final com.lailcs.service.ChangeEvidenceService evidence;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;

    public LandChangeController(TaskService tasks, LandChangeRepository changes, LandChangeCaseRepository cases,
                               com.lailcs.service.ChangeEvidenceService evidence,
                               org.springframework.jdbc.core.JdbcTemplate jdbc) {
        this.tasks = tasks;
        this.changes = changes;
        this.cases = cases;
        this.evidence = evidence;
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

        // 每个"类别迁移"的面积加权置信度：AI 的 0.4 置信多边形与人工核定的 1.0 不该同权
        var confidence = changes.transitionConfidence(baseline, first, comparison, second);
        double weighted = 0;
        double weightedArea = 0;
        var transitions = result.withArray("transitions");
        for (var node : transitions) {
            if (!(node instanceof ObjectNode transition)) {
                continue;
            }
            String key = transition.path("from_class").asInt() + "-" + transition.path("to_class").asInt();
            Double conf = confidence.get(key);
            if (conf != null) {
                transition.put("confidence", round(conf));
                transition.put("low_confidence", conf < LOW_CONFIDENCE);
                double area = transition.path("area_m2").asDouble();
                weighted += conf * area;
                weightedArea += area;
            }
        }
        var patches = result.withArray("patches");
        for (var node : patches) {
            if (!(node instanceof ObjectNode patch)) {
                continue;
            }
            Double conf = confidence.get(patch.path("from_class").asInt() + "-" + patch.path("to_class").asInt());
            if (conf != null) {
                patch.put("confidence", round(conf));
                patch.put("low_confidence", conf < LOW_CONFIDENCE);
            }
        }

        var radiometry = radiometry(baseline, comparison);
        result.set("radiometry", radiometry);
        if (weightedArea > 0) {
            // 辐射不可比时给置信度打折：亮度比越偏，同一块图斑被判成两类就越可能是漂移
            double factor = radiometry.path("comparable").asBoolean(true) ? 1.0 : radiometry.path("discount").asDouble(1);
            result.put("change_confidence", round(weighted / weightedArea * factor));
        }
        // 影像证据：两期原始像元在这块变化片上到底变没变（与分类置信度是两条独立证据）
        attachEvidence(result, baseline, comparison);
        result.set("warnings", brightnessWarnings(result, baseline, comparison, radiometry));
        return result;
    }

    /**
     * 给每块变化片补 {@code image_support}（0..1），并在结果级汇总
     * {@code evidence{supported_patches, unsupported_patches, ...}}。
     *
     * <p>为什么不把不支持的变化片直接删掉：删了就"没有变化"了，那是另一句谎话。正确做法是
     * 原样返回、带上证据强度，让前端默认隐藏、让人工决定——"标出来"永远优于"悄悄过滤"。</p>
     */
    private void attachEvidence(ObjectNode result, UUID baseline, UUID comparison) {
        var node = result.objectNode();
        var patches = result.withArray("patches");
        String basePath = changes.firstImagePath(baseline);
        String compPath = changes.firstImagePath(comparison);
        if (patches.isEmpty() || basePath == null || compPath == null) {
            node.put("threshold", com.lailcs.service.ChangeEvidenceService.THRESHOLD);
            node.put("method", "none");
            node.put("sampled_patches", 0);
            node.put("supported_patches", 0);
            node.put("unsupported_patches", 0);
            node.put("supported_area_m2", 0.0);
            node.put("unsupported_area_m2", 0.0);
            result.set("evidence", node);
            return;
        }

        var geometries = new java.util.ArrayList<com.fasterxml.jackson.databind.JsonNode>(patches.size());
        for (var patch : patches) {
            geometries.add(patch.path("geometry"));
        }
        try {
            var evidences = evidence.evaluate(new java.io.File(basePath), new java.io.File(compPath), geometries);
            int supported = 0;
            int unsupported = 0;
            int unsampled = 0;
            double supportedArea = 0;
            double unsupportedArea = 0;
            for (int i = 0; i < patches.size(); i++) {
                var patch = (ObjectNode) patches.get(i);
                var item = evidences.get(i);
                double area = patch.path("area_m2").asDouble();
                if (item.support() == null) {
                    patch.putNull("image_support");
                    patch.put("image_support_samples", item.samples());
                    patch.put("evidence", "unsampled");
                    unsampled++;
                    continue;
                }
                patch.put("image_support", round(item.support()));
                patch.put("image_support_samples", item.samples());
                patch.put("evidence", item.supported() ? "supported" : "unsupported");
                if (item.supported()) {
                    supported++;
                    supportedArea += area;
                } else {
                    unsupported++;
                    unsupportedArea += area;
                }
            }
            node.put("threshold", com.lailcs.service.ChangeEvidenceService.THRESHOLD);
            node.put("method", "pixel_diff");
            node.put("sampled_patches", supported + unsupported);
            node.put("supported_patches", supported);
            node.put("unsupported_patches", unsupported);
            node.put("unsampled_patches", unsampled);
            node.put("supported_area_m2", round(supportedArea));
            node.put("unsupported_area_m2", round(unsupportedArea));
        } catch (Exception e) {
            // 读影像失败不该让整个变化结论 500：标记为不可用，前端照常展示分类结果
            log.warn("影像证据计算失败（baseline={}, comparison={}）：{}", baseline, comparison, e.toString());
            node.put("threshold", com.lailcs.service.ChangeEvidenceService.THRESHOLD);
            node.put("method", "unavailable");
            node.put("sampled_patches", 0);
            node.put("supported_patches", 0);
            node.put("unsupported_patches", 0);
            node.put("supported_area_m2", 0.0);
            node.put("unsupported_area_m2", 0.0);
            for (var patch : patches) {
                ((ObjectNode) patch).putNull("image_support");
            }
        }
        result.set("evidence", node);
    }

    /** 低于此值的类别迁移视为"需要人工复核的变化"。 */
    private static final double LOW_CONFIDENCE = 0.5;

    private static double round(double value) {
        return Math.round(value * 10000d) / 10000d;
    }

    /**
     * 两期影像的辐射可比性。
     *
     * <p>{@code gain_ratio = 第二期平均亮度 / 第一期平均亮度}（0..1 归一化亮度，上传时算好存
     * {@code images.mean_luma}）。同一块地、同一季节、同一曝光下它应该接近 1；偏离越大，
     * 说明两期影像的成像条件差得越多，"类别变了"就越可能只是"像元变亮/变暗了"。</p>
     *
     * <p>为什么要单独给一个对象而不是只塞一句警告：前端要拿 {@code comparable} 决定要不要
     * 把变化图层默认关掉，也要拿 {@code discount} 校正可信度。历史影像没有 mean_luma 时
     * 返回 null 字段，调用方不得据此猜测。</p>
     */
    private ObjectNode radiometry(UUID baseline, UUID comparison) {
        var node = new com.fasterxml.jackson.databind.ObjectMapper().createObjectNode();
        Double[] luma = changes.meanLuma(baseline, comparison);
        Double base = luma == null ? null : luma[0];
        Double comp = luma == null ? null : luma[1];
        if (base == null || comp == null || base <= 0 || comp <= 0) {
            node.putNull("baseline_mean_luma");
            node.putNull("comparison_mean_luma");
            node.putNull("gain_ratio");
            node.put("comparable", true);
            node.put("discount", 1.0);
            node.put("method", "none");
            return node;
        }
        double ratio = comp / base;
        double lower = Math.min(base, comp) / Math.max(base, comp);
        // 亮度比落在 0.8–1.25 之内视为可比；超出则按 min/max 给置信度打折（不只是"提醒一句"）
        boolean comparable = ratio >= 0.8 && ratio <= 1.25;
        node.put("baseline_mean_luma", round(base));
        node.put("comparison_mean_luma", round(comp));
        node.put("gain_ratio", round(ratio));
        node.put("comparable", comparable);
        node.put("discount", comparable ? 1.0 : round(lower));
        node.put("method", comparable ? "none" : "confidence_discount");
        return node;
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
                                                                             UUID baseline, UUID comparison,
                                                                             ObjectNode radiometry) {
        var warnings = result.arrayNode();
        double changed = result.path("changed_area_m2").asDouble();
        double common = result.path("common_area_m2").asDouble();
        double changedRatio = common <= 0 ? 0 : changed / common;
        if (changedRatio > 0.25) {
            warnings.add(String.format(
                    "变化面积占共同覆盖区 %.0f%%（>25%%），两期成像条件差异可能造成分类漂移，建议先核对影像亮度与季节",
                    changedRatio * 100));
        }
        if (!radiometry.path("comparable").asBoolean(true)) {
            warnings.add(String.format(
                    "两期影像平均亮度相差较大（增益比 %.2f，实测均值 %.3f vs %.3f）：变化置信度已按 %.0f%% 打折，建议先做辐射归一化或挑选成像条件相近的影像",
                    radiometry.path("gain_ratio").asDouble(),
                    radiometry.path("baseline_mean_luma").asDouble(),
                    radiometry.path("comparison_mean_luma").asDouble(),
                    radiometry.path("discount").asDouble() * 100));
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
