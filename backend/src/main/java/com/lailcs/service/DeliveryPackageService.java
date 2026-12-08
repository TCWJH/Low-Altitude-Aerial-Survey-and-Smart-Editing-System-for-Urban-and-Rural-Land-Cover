package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.common.Classes;
import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueOut;
import com.lailcs.dto.StatsDtos.StatsOut;
import com.lailcs.repo.FieldCheckRepository;
import com.lailcs.repo.ImageRepository;
import com.lailcs.repo.PolygonRepository;
import com.lailcs.repo.SurveyAreaRepository;
import com.lailcs.security.AuthPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

@Service
public class DeliveryPackageService {
    private static final Logger log = LoggerFactory.getLogger(DeliveryPackageService.class);
    private final ObjectMapper json;
    private final TaskService tasks;
    private final PolygonRepository polygons;
    private final ExportService export;
    private final StatsService stats;
    private final SurveyAreaRepository areas;
    private final ImageRepository images;
    private final ReportService reports;
    private final ReviewIssueService issues;
    private final FieldCheckRepository fieldChecks;

    public DeliveryPackageService(ObjectMapper json, TaskService tasks, PolygonRepository polygons,
                                  ExportService export, StatsService stats, SurveyAreaRepository areas,
                                  ImageRepository images, ReportService reports, ReviewIssueService issues,
                                  FieldCheckRepository fieldChecks) {
        this.json = json;
        this.tasks = tasks;
        this.polygons = polygons;
        this.export = export;
        this.stats = stats;
        this.areas = areas;
        this.images = images;
        this.reports = reports;
        this.issues = issues;
        this.fieldChecks = fieldChecks;
    }

    public record Check(String code, String severity) {}

    public record QualitySummary(double scopeM2, double coveredM2, double gapM2, double overlapM2,
                                 double outsideM2, double coveragePercent) {}

    public record Preflight(int version, int currentVersion, boolean approved, boolean verificationReady,
                            long polygonCount, int scopeRevision, QualitySummary quality,
                            Long unresolvedBlockingIssues, Long unresolvedAdvisoryIssues,
                            Long pendingFieldChecks, Long overdueFieldChecks, List<Check> checks) {}

    private record DeliverySnapshot(TaskRow task, StatsOut stats, SurveyAreaRepository.Boundary boundary,
                                    SurveyAreaRepository.Quality quality, List<ReviewIssueOut> reviewIssues,
                                    List<FieldCheckRepository.Check> fieldChecks, Preflight preflight) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Preflight preflight(AuthPrincipal principal, UUID taskId, Integer version) {
        return snapshot(principal, taskId, version).preflight();
    }

    private DeliverySnapshot snapshot(AuthPrincipal principal, UUID taskId, Integer version) {
        var task = tasks.getForView(principal, taskId);
        TaskState.ensureAction(task, "read_result");
        int selected = version == null ? task.currentVersion() : version;
        if (selected < 1 || selected > task.currentVersion()) {
            throw ApiException.validationError("请选择任务已有的成果版本", null);
        }
        boolean current = selected == task.currentVersion();
        boolean approved = current && TaskState.DONE.equals(task.status());
        var summary = stats.get(taskId, selected, null, null);
        long polygonCount = summary.items().stream().mapToLong(row -> row.polygonCount()).sum();
        var boundary = areas.latest(taskId);
        var quality = boundary.revision() > 0 ? areas.check(taskId, selected, boundary.revision()) : null;
        var qualitySummary = quality == null ? null : new QualitySummary(
                quality.scopeM2(), quality.coveredM2(), quality.gapM2(), quality.overlapM2(), quality.outsideM2(),
                quality.scopeM2() > 0 ? Math.min(100, 100 * quality.coveredM2() / quality.scopeM2()) : 0);
        var review = current ? issues.list(principal, taskId, null, null, null) : List.<ReviewIssueOut>of();
        var patrol = current ? fieldChecks.list(taskId) : List.<FieldCheckRepository.Check>of();
        var open = review.stream().filter(issue -> "open".equals(issue.status()) || "fixed".equals(issue.status())).toList();
        Long unresolved = current ? open.stream().filter(ReviewIssueOut::blocking).count() : null;
        Long advisoryIssues = current ? open.size() - unresolved : null;
        Long pending = current ? patrol.stream().filter(check -> "pending".equals(check.status())).count() : null;
        Long overdue = current ? patrol.stream().filter(FieldCheckRepository.Check::overdue).count() : null;
        var checks = new ArrayList<Check>();
        if (!current) checks.add(new Check("historical_version", "blocker"));
        if (current && !approved) checks.add(new Check("review_required", "blocker"));
        if (polygonCount == 0) checks.add(new Check("no_polygons", "blocker"));
        if (unresolved != null && unresolved > 0) checks.add(new Check("blocking_issues", "blocker"));
        if (pending != null && pending > 0) checks.add(new Check("pending_field_checks", "blocker"));
        if (quality == null || quality.scopeM2() <= 0) checks.add(new Check("scope_required", "blocker"));
        if (advisoryIssues != null && advisoryIssues > 0) checks.add(new Check("open_advisory_issues", "advisory"));
        if (quality != null) {
            // Surface discrepancies are measurements for the reviewer to interpret.
            // The tolerance for delivery varies with survey scale and contract.
            if (quality.gapM2() > 0.01) checks.add(new Check("coverage_gaps", "advisory"));
            if (quality.overlapM2() > 0.01) checks.add(new Check("overlap", "advisory"));
            if (quality.outsideM2() > 0.01) checks.add(new Check("outside_scope", "advisory"));
        }
        var preflight = new Preflight(selected, task.currentVersion(), approved,
                checks.stream().noneMatch(check -> "blocker".equals(check.severity())),
                polygonCount, boundary.revision(), qualitySummary, unresolved, advisoryIssues, pending, overdue,
                List.copyOf(checks));
        return new DeliverySnapshot(task, summary, boundary, quality, review, patrol, preflight);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public ExportService.ExportResult build(AuthPrincipal principal, UUID taskId, Integer version, String mode) {
        if (!"working_copy".equals(mode) && !"verified".equals(mode)) {
            throw ApiException.validationError("交付包类型仅支持 working_copy 和 verified", null);
        }
        boolean verified = "verified".equals(mode);
        var snapshot = snapshot(principal, taskId, version);
        var preflight = snapshot.preflight();
        if (verified && !preflight.verificationReady()) {
            throw new ApiException(409, "DELIVERY_PREFLIGHT_BLOCKED", "交付条件已变化或仍有阻断事项，请重新检查");
        }
        var task = snapshot.task();
        int selected = preflight.version();
        var manifest = json.createObjectNode();
        manifest.put("schema_version", 1);
        manifest.put("task_id", taskId.toString());
        manifest.put("task_name", task.name());
        manifest.put("version", selected);
        manifest.put("release_status", preflight.approved() ? "approved" : "working_copy");
        manifest.put("package_status", mode);
        manifest.set("preflight", json.valueToTree(preflight));
        manifest.put("crs", "EPSG:4326");
        manifest.put("generated_at", OffsetDateTime.now().toString());
        var sources = manifest.putArray("source_images");
        for (var source : images.listByTask(taskId)) {
            var item = sources.addObject();
            item.put("filename", source.filename());
            item.put("width", source.width());
            item.put("height", source.height());
            item.put("crs", source.crs());
        }
        var boundary = snapshot.boundary();
        manifest.put("scope_revision", boundary.revision());
        var hashes = manifest.putObject("sha256");
        var bytes = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(bytes, StandardCharsets.UTF_8)) {
            var vector = export.export("geojson", "land-cover", selected,
                    polygons.listByVersion(taskId, selected, null, null), "EPSG:4326");
            add(zip, hashes, vector.mediaType().equals("application/zip") ? "land-cover.geojson.zip" : "land-cover.geojson",
                    vector.body());
            add(zip, hashes, "area-by-class.csv", csv(snapshot.stats()).getBytes(StandardCharsets.UTF_8));
            var pdf = new ByteArrayOutputStream();
            reports.writePdf(task, selected, pdf, null);
            add(zip, hashes, "survey-report.pdf", pdf.toByteArray());
            if (snapshot.quality() != null) {
                var checked = snapshot.quality();
                manifest.set("quality", json.valueToTree(Map.of("scope_m2", checked.scopeM2(),
                        "covered_m2", checked.coveredM2(), "gap_m2", checked.gapM2(),
                        "overlap_m2", checked.overlapM2(), "outside_m2", checked.outsideM2())));
                var quality = collection();
                addGeometry(quality, boundary.geometry(), "scope");
                addGeometry(quality, checked.gaps(), "gap");
                addGeometry(quality, checked.overlaps(), "overlap");
                addGeometry(quality, checked.outside(), "outside");
                add(zip, hashes, "survey-quality.geojson", json.writeValueAsBytes(quality));
            }
            if (selected == preflight.currentVersion()) {
                var review = collection();
                for (var issue : snapshot.reviewIssues()) {
                    var feature = review.withArray("features").addObject();
                    feature.put("type", "Feature");
                    feature.put("id", issue.id().toString());
                    var point = feature.putObject("geometry");
                    point.put("type", "Point");
                    point.set("coordinates", json.valueToTree(issue.point()));
                    var properties = (ObjectNode) json.valueToTree(issue);
                    properties.remove("point");
                    feature.set("properties", properties);
                }
                manifest.put("unresolved_blocking_issues", preflight.unresolvedBlockingIssues());
                add(zip, hashes, "review-issues.geojson", json.writeValueAsBytes(review));
                var patrol = collection();
                for (var check : snapshot.fieldChecks()) {
                    var item = patrol.withArray("features").addObject();
                    item.put("type", "Feature");
                    item.put("id", check.id().toString());
                    var geo = item.putObject("geometry");
                    geo.put("type", "Point");
                    geo.set("coordinates", json.valueToTree(check.point()));
                    ObjectNode properties = json.valueToTree(check);
                    properties.remove("point");
                    item.set("properties", properties);
                }
                if (!patrol.withArray("features").isEmpty()) {
                    add(zip, hashes, "field-checks.geojson", json.writeValueAsBytes(patrol));
                }
            }
            String guide = """
                    地表覆盖调查成果 · v%d · %s

                    land-cover.geojson：图斑，在 QGIS 中加载。大文件请先解开内层压缩包。
                    area-by-class.csv：分类面积和图斑数量，可用 WPS 表格打开。面积按各图斑汇总。
                    survey-report.pdf：调查报告。
                    survey-quality.geojson：有独立调查边界时提供，含边界、漏绘区、重叠区和越界区。
                    review-issues.geojson：当前版本的审核定位与处理记录。
                    field-checks.geojson：当前任务已有的巡查点及现场结论。
                    manifest.json：版本、影像清单、交付检查和各文件的 SHA-256。质检覆盖面积按并集计算。
                    未覆盖、重叠和越界的面积请结合任务作业尺度及验收规范复核。
                    """.formatted(selected, verified ? "已核验交付包" : "工作稿");
            add(zip, hashes, "README.txt", ("\uFEFF" + guide).getBytes(StandardCharsets.UTF_8));
            zip.putNextEntry(new ZipEntry("manifest.json"));
            zip.write(json.writerWithDefaultPrettyPrinter().writeValueAsBytes(manifest));
            zip.closeEntry();
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            log.error("打包调查成果失败 task={} version={}", taskId, selected, e);
            throw ApiException.internalError();
        }
        return new ExportService.ExportResult(bytes.toByteArray(),
                "survey-" + taskId.toString().substring(0, 8) + "-v" + selected + (verified ? "-verified" : "") + ".zip",
                "application/zip");
    }

    private ObjectNode collection() {
        ObjectNode collection = json.createObjectNode();
        collection.put("type", "FeatureCollection");
        collection.putArray("features");
        return collection;
    }

    private void addGeometry(ObjectNode collection, JsonNode geometry, String type) {
        if (geometry == null || geometry.isNull()) {
            return;
        }
        var feature = collection.withArray("features").addObject();
        feature.put("type", "Feature");
        feature.set("geometry", geometry);
        feature.putObject("properties").put("region", type);
    }

    private static String csv(StatsOut summary) {
        var csv = new StringBuilder("\uFEFF类别编码,类别,面积（平方米）,面积（亩）,图斑数,面积占比\r\n");
        for (var row : summary.items()) {
            csv.append(row.classId()).append(',').append(Classes.cnName(row.classId())).append(',')
                    .append(row.areaM2()).append(',').append(row.areaMu()).append(',').append(row.polygonCount())
                    .append(',').append(row.ratio()).append("\r\n");
        }
        return csv.toString();
    }

    private static void add(ZipOutputStream zip, ObjectNode checksums, String name, byte[] content)
            throws IOException, java.security.NoSuchAlgorithmException {
        zip.putNextEntry(new ZipEntry(name));
        zip.write(content);
        zip.closeEntry();
        checksums.put(name, HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content)));
    }
}
