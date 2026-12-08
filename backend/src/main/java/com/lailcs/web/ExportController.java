package com.lailcs.web;

import com.lailcs.common.ApiException;
import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.StatsDtos.ReportOut;
import com.lailcs.dto.StatsDtos.ReportRequest;
import com.lailcs.repo.PolygonRepository;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.DeliveryPackageService;
import com.lailcs.service.ExportService;
import com.lailcs.service.ReportService;
import com.lailcs.service.TaskService;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/** 契约 §4.7：导出三格式 + PDF 报告。 */
@RestController
@RequestMapping("/api/v1/tasks/{taskId}")
public class ExportController {

    private final ExportService export;
    private final ReportService reports;
    private final PolygonRepository polygons;
    private final TaskService tasks;
    private final DeliveryPackageService delivery;

    public ExportController(ExportService export, ReportService reports,
                            PolygonRepository polygons, TaskService tasks, DeliveryPackageService delivery) {
        this.export = export;
        this.reports = reports;
        this.polygons = polygons;
        this.tasks = tasks;
        this.delivery = delivery;
    }

    @GetMapping("/delivery")
    public ResponseEntity<Resource> delivery(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId,
                                            @RequestParam(required = false) Integer version,
                                            @RequestParam(defaultValue = "working_copy") String mode) {
        var result = delivery.build(principal, taskId, version, mode);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(result.mediaType()))
                .header("Content-Disposition", ExportService.contentDisposition(result.filename()))
                .body(new ByteArrayResource(result.body()));
    }

    @GetMapping("/delivery/preflight")
    public DeliveryPackageService.Preflight deliveryPreflight(@CurrentUser AuthPrincipal principal,
                                                              @PathVariable UUID taskId,
                                                              @RequestParam(required = false) Integer version) {
        return delivery.preflight(principal, taskId, version);
    }

    @GetMapping("/export")
    public ResponseEntity<Resource> export(@CurrentUser AuthPrincipal principal,
                                           @PathVariable UUID taskId,
                                           @RequestParam(defaultValue = "geojson") String format,
                                           @RequestParam(defaultValue = "EPSG:4326") String crs,
                                           @RequestParam(required = false) Integer version,
                                           @RequestParam(required = false) String bbox,
                                           @RequestParam(required = false) String ids) {
        TaskRow task = tasks.getForView(principal, taskId);
        int v = TaskState.resolveReadableVersion(task, version);
        var box = parseBbox(bbox);
        var wanted = parseIds(ids);
        var rows = polygons.listByVersion(taskId, v, box, null);
        if (wanted != null) {
            rows = rows.stream().filter(r -> wanted.contains(r.featureId())).toList();
        }
        ExportService.ExportResult result = export.export(format, task.name(), v, rows, crs);
        return fileResponse(result.mediaType(), result.filename(), result.body());
    }

    /**
     * 把导出结果先落到临时文件，再用 {@link FileSystemResource} 往外推。
     *
     * <p>为什么不直接 {@code new ByteArrayResource(bytes)}：一条 5000 图斑的 GeoJSON 大约 3 MB，
     * 十余万图斑的成果包能到 100 MB 以上；直接挂在响应体上时，Spring 还需要把它再完整读一遍写 socket，
     * 等于同一份数据在堆里同时存在两份，并发几个导出就可能 OOM。走文件后 JVM 只需要固定大小的缓冲区，
     * 临时文件在响应结束后（{@code deleteOnExit}）清理。</p>
     */
    private ResponseEntity<Resource> fileResponse(String mediaType, String filename, byte[] body) {
        try {
            Path tmp = Files.createTempFile("lailcs-export-", filename.endsWith(".zip") ? ".zip" : ".dat");
            tmp.toFile().deleteOnExit();
            Files.write(tmp, body);
            Resource resource = new FileSystemResource(tmp);
            return ResponseEntity.ok()
                    .contentType(MediaType.parseMediaType(mediaType))
                    .header("Content-Disposition", ExportService.contentDisposition(filename))
                    .contentLength(resource.contentLength())
                    .body(resource);
        } catch (java.io.IOException e) {
            throw ApiException.internalError();
        }
    }

    @PostMapping("/report")
    public ResponseEntity<ReportOut> createReport(@CurrentUser AuthPrincipal principal,
                                                  @PathVariable UUID taskId,
                                                  @RequestBody(required = false) ReportRequest body) {
        TaskRow task = tasks.getForView(principal, taskId);
        // 报告是"结果"的呈现：只有 reviewing/done 才允许出（与查看多边形、统计、导出同一道门）
        com.lailcs.common.TaskState.ensureAction(task, "read_result");
        ReportRequest req = body == null ? new ReportRequest(null, null) : body;
        int v = req.version() == null ? task.currentVersion() : req.version();
        if (v < 1 || v > task.currentVersion()) {
            throw com.lailcs.common.ApiException.validationError("请选择任务已有的成果版本", null);
        }
        ReportOut out = reports.create(task, v, req.mapSnapshot());
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(out);
    }

    @GetMapping("/report/{reportId}")
    public ResponseEntity<?> getReport(@CurrentUser AuthPrincipal principal,
                                       @PathVariable UUID taskId,
                                       @PathVariable UUID reportId,
                                       @RequestParam(defaultValue = "0") String download) {
        tasks.getForView(principal, taskId);
        ReportOut out = reports.get(reportId);
        if (!taskId.equals(out.taskId())) {
            throw com.lailcs.common.ApiException.notFound("报告");
        }
        if ("1".equals(download) && "ready".equals(out.status())) {
            Path pdf = reports.path(reportId);
            if (!Files.exists(pdf)) {
                throw com.lailcs.common.ApiException.notFound("报告文件");
            }
            return ResponseEntity.ok()
                    .contentType(MediaType.APPLICATION_PDF)
                    .header("Content-Disposition", ExportService.contentDisposition("report.pdf"))
                    .body(new FileSystemResource(pdf));
        }
        return ResponseEntity.ok(out);
    }

    private double[] parseBbox(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        String[] parts = text.split(",", -1);
        if (parts.length != 4) {
            throw ApiException.validationError("bbox 必须是 minLon,minLat,maxLon,maxLat", null);
        }
        double[] box = new double[4];
        try {
            for (int i = 0; i < box.length; i++) {
                box[i] = Double.parseDouble(parts[i].trim());
                if (!Double.isFinite(box[i])) {
                    throw ApiException.validationError("bbox 必须包含有限坐标", null);
                }
            }
        } catch (NumberFormatException e) {
            throw ApiException.validationError("bbox 不是合法的数字", null);
        }
        return box;
    }

    private Set<UUID> parseIds(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Arrays.stream(text.split(",")).map(String::trim).filter(s -> !s.isEmpty())
                    .map(UUID::fromString).collect(Collectors.toSet());
        } catch (IllegalArgumentException e) {
            throw ApiException.validationError("ids 里有非法的 UUID", null);
        }
    }
}
