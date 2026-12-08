package com.lailcs.service;

import com.lailcs.common.Classes;
import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.ReviewIssueDtos.QualityFinding;
import com.lailcs.dto.ReviewIssueDtos.QualityGateReport;
import com.lailcs.dto.ReviewIssueDtos.QualitySummary;
import com.lailcs.repo.ReviewIssueRepository;
import com.lailcs.security.AuthPrincipal;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 基期质量门：在拿这份成果去做变化分析之前，先按规则自检一遍。
 *
 * <p>为什么必须有这一层：辐射归一化只能消掉"成像条件差异"，消不掉"基期把旱地判成水体"。
 * 实测 Davis 2018 基期有 23.6 万平方米被判定为水体（占已分类面积 63%），同一块地在 2022 年是
 * 光伏板/厂房；两期一减就得到"水体变建筑 15 万平方米"的假结论。这类错误不是模型抖动，
 * 而是系统性偏差，必须在分析之前暴露出来。</p>
 *
 * <p>四条规则（都可解释、都能给出实测值）：</p>
 * <ol>
 *   <li><b>background_share</b>：背景（class 1 之外没被分类的部分）占影像范围的比例。过高说明
 *       影像范围/模型适配有问题，或者调查边界没盖住。</li>
 *   <li><b>class_share_dominant</b>：单一类别占已分类面积的比例。城市/城乡结合部里某一类
 *       超过一半，通常是把大片裸地/场地误判成了该类（水体是最常见的重灾区）。</li>
 *   <li><b>dominant_polygon</b>：单个图斑占已分类面积的比例。一个图斑盖住全图，多半是
 *       后处理/矢量化出了问题。</li>
 *   <li><b>low_confidence_area</b>：置信度 &lt; 0.5 的面积占比。高说明模型在这片影像上没把握，
 *       变化结论要打折。</li>
 * </ol>
 *
 * <p>这些结果写成 {@code review_issues}（source=quality_gate、blocking=false），因此不会阻断
 * 审核 / 交付，也不会混进人工问题的计数——它们是"建议复核"，不是"谁提的问题"。</p>
 */
@Service
public class QualityGateService {

    private static final double BACKGROUND_WARN = 0.50;
    private static final double BACKGROUND_SEVERE = 0.70;
    private static final double CLASS_SHARE_WARN = 0.45;
    private static final double CLASS_SHARE_SEVERE = 0.60;
    private static final double POLYGON_SHARE_WARN = 0.15;
    private static final double POLYGON_SHARE_SEVERE = 0.30;
    private static final double LOW_CONF_SHARE_WARN = 0.20;

    private final JdbcTemplate jdbc;
    private final TaskService tasks;
    private final ReviewIssueRepository issues;

    public QualityGateService(JdbcTemplate jdbc, TaskService tasks, ReviewIssueRepository issues) {
        this.jdbc = jdbc;
        this.tasks = tasks;
        this.issues = issues;
    }

    private record ClassStat(int classId, double area, double confidence) {
    }

    private record PolygonStat(UUID featureId, double area, double confidence, double lng, double lat) {
    }

    /**
     * 跑一遍自检并把结果落库（重复运行会先清掉上一轮的 open 结果，不会越积越多）。
     */
    @Transactional
    public QualityGateReport run(AuthPrincipal principal, UUID taskId) {
        TaskRow task = tasks.getForView(principal, taskId);
        TaskState.ensureAction(task, "read_result");

        List<ClassStat> classes = jdbc.query("""
                SELECT class_id, sum(fn_survey_area_m2(geometry)) AS area,
                       sum(fn_survey_area_m2(geometry) * COALESCE(confidence, 1)::float8) AS wconf
                  FROM polygons
                 WHERE task_id = ?::uuid AND valid_to IS NULL AND class_id BETWEEN 2 AND 7
                 GROUP BY class_id
                 ORDER BY area DESC
                """, (rs, i) -> {
            double area = rs.getDouble("area");
            double wconf = rs.getDouble("wconf");
            return new ClassStat(rs.getInt("class_id"), area, area <= 0 ? 1.0 : wconf / area);
        }, taskId);
        double classified = classes.stream().mapToDouble(ClassStat::area).sum();
        double weightedConfidence = classified <= 0 ? 1.0
                : classes.stream().mapToDouble(c -> c.area() * c.confidence()).sum() / classified;

        Double bboxArea = jdbc.queryForObject(
                "SELECT fn_survey_area_m2(bbox) FROM tasks WHERE id = ?::uuid", Double.class, taskId);
        double coverage = bboxArea == null || bboxArea <= 0 ? 1.0 : Math.min(1.0, classified / bboxArea);

        double lowConfidenceArea = jdbc.queryForObject("""
                SELECT COALESCE(sum(fn_survey_area_m2(geometry))
                                FILTER (WHERE COALESCE(confidence, 1) < 0.5), 0)
                  FROM polygons
                 WHERE task_id = ?::uuid AND valid_to IS NULL AND class_id BETWEEN 2 AND 7
                """, Double.class, taskId);

        List<PolygonStat> largest = jdbc.query("""
                SELECT feature_id, fn_survey_area_m2(geometry) AS area, confidence,
                       ST_X(ST_PointOnSurface(geometry)) AS lng, ST_Y(ST_PointOnSurface(geometry)) AS lat
                  FROM polygons
                 WHERE task_id = ?::uuid AND valid_to IS NULL AND class_id BETWEEN 2 AND 7
                 ORDER BY area DESC
                 LIMIT 5
                """, (rs, i) -> new PolygonStat(
                rs.getObject("feature_id", UUID.class),
                rs.getDouble("area"),
                rs.getObject("confidence") == null ? 1.0 : rs.getDouble("confidence"),
                rs.getDouble("lng"), rs.getDouble("lat")), taskId);

        List<Double> center = center(taskId);
        List<QualityFinding> findings = new ArrayList<>();

        // 规则 1：背景占比（影像范围内没被分类的部分）
        double background = Math.max(0, 1 - coverage);
        if (background >= BACKGROUND_WARN && classified > 0) {
            String severity = background >= BACKGROUND_SEVERE ? "severe" : "warning";
            findings.add(finding("background_share", severity,
                    String.format("背景/未分类占影像范围的 %.0f%%（影像 %.0f m²，已分类 %.0f m²）："
                                    + "可能是调查边界没盖住，或模型对该影像域不适配；先确认范围与影像，再拿这份基期做变化分析",
                            background * 100, bboxArea, classified),
                    round(background), null, center, null, findings.size()));
        }

        // 规则 2：单一类别占比过高
        if (classified > 0) {
            for (ClassStat stat : classes) {
                double share = stat.area() / classified;
                if (share < CLASS_SHARE_WARN) {
                    continue;
                }
                String severity = share >= CLASS_SHARE_SEVERE ? "severe" : "warning";
                findings.add(finding("class_share_dominant", severity,
                        String.format("%s 占已分类面积的 %.0f%%（%.0f m²，平均置信度 %.2f）：单一类别覆盖过半，"
                                        + "常见于把大片裸地/场地误判成该类，建议抽查该类别后再做变化分析",
                                Classes.cnName(stat.classId()), share * 100, stat.area(), stat.confidence()),
                        round(share), null, center, null, findings.size()));
                break; // 只报占比最高的那一类，避免同一问题刷屏
            }
        }

        // 规则 3：单个图斑过大
        if (classified > 0) {
            int reported = 0;
            for (PolygonStat polygon : largest) {
                double share = polygon.area() / classified;
                if (share < POLYGON_SHARE_WARN || reported >= 2) {
                    continue;
                }
                String severity = share >= POLYGON_SHARE_SEVERE ? "severe" : "warning";
                findings.add(finding("dominant_polygon", severity,
                        String.format("单个图斑占已分类面积 %.0f%%（%.0f m²，置信度 %.2f）："
                                        + "一个图斑盖住全图通常是矢量化/后处理问题，建议拆分或重跑",
                                share * 100, polygon.area(), polygon.confidence()),
                        round(share), polygon.featureId(),
                        List.of(round(polygon.lng(), 6), round(polygon.lat(), 6)), null, findings.size()));
                reported++;
            }
        }

        // 规则 4：低置信度面积占比
        if (classified > 0) {
            double lowShare = lowConfidenceArea / classified;
            if (lowShare >= LOW_CONF_SHARE_WARN) {
                findings.add(finding("low_confidence_area", "warning",
                        String.format("置信度低于 0.5 的面积占 %.0f%%（%.0f m²）：模型在这片影像上把握不足，"
                                        + "变化结论应降级解读，建议补拍或人工复核",
                                lowShare * 100, lowConfidenceArea),
                        round(lowShare), null, center, null, findings.size()));
            }
        }

        // 落库：先清上一轮 open 的自检问题，再写这一轮
        issues.deleteOpenQualityGate(taskId);
        List<QualityFinding> persisted = new ArrayList<>(findings.size());
        for (QualityFinding f : findings) {
            UUID issueId = UUID.randomUUID();
            issues.insert(issueId, taskId, f.featureId(), f.point().get(0), f.point().get(1),
                    task.currentVersion(), categoryOf(f.ruleCode()), f.description(), false,
                    principal.id(), "quality_gate", f.severity(), f.ruleCode());
            persisted.add(new QualityFinding(f.ruleCode(), f.severity(), f.description(),
                    f.metric(), f.featureId(), f.point(), issueId));
        }

        int severe = (int) persisted.stream().filter(f -> "severe".equals(f.severity())).count();
        int warning = (int) persisted.stream().filter(f -> "warning".equals(f.severity())).count();
        int info = (int) persisted.stream().filter(f -> "info".equals(f.severity())).count();
        return new QualityGateReport(taskId, task.currentVersion(), OffsetDateTime.now(),
                new QualitySummary(severe, warning, info, 4, round(coverage), round(weightedConfidence)),
                persisted, issues.countOpenBySource(taskId));
    }

    private QualityFinding finding(String ruleCode, String severity, String description, Double metric,
                                   UUID featureId, List<Double> point, UUID issueId, int index) {
        return new QualityFinding(ruleCode, severity, description, metric, featureId, point, issueId);
    }

    private static String categoryOf(String ruleCode) {
        return switch (ruleCode) {
            case "class_share_dominant" -> "wrong_class";
            case "background_share" -> "missing";
            default -> "other";
        };
    }

    private List<Double> center(UUID taskId) {
        List<Double[]> rows = jdbc.query("""
                SELECT ST_X(ST_Centroid(bbox)) AS lng, ST_Y(ST_Centroid(bbox)) AS lat
                  FROM tasks WHERE id = ?::uuid AND bbox IS NOT NULL
                """, (rs, i) -> new Double[]{rs.getDouble("lng"), rs.getDouble("lat")}, taskId);
        if (rows.isEmpty()) {
            return List.of(0.0, 0.0);
        }
        return List.of(round(rows.get(0)[0], 6), round(rows.get(0)[1], 6));
    }

    private static double round(double value) {
        return Math.round(value * 10000d) / 10000d;
    }

    private static double round(double value, int digits) {
        double factor = Math.pow(10, digits);
        return Math.round(value * factor) / factor;
    }
}
