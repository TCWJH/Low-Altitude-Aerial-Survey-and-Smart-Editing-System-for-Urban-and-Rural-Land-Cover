package com.lailcs.web;

import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.PolygonDtos.BatchWriteResult;
import com.lailcs.dto.PolygonDtos.PolygonBatch;
import com.lailcs.dto.PolygonDtos.PolygonCollection;
import com.lailcs.dto.PolygonDtos.PolygonCreate;
import com.lailcs.dto.PolygonDtos.PolygonDeleteResult;
import com.lailcs.dto.PolygonDtos.PolygonUpdate;
import com.lailcs.dto.PolygonDtos.PolygonWriteResult;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.ParcelImportService;
import com.lailcs.service.PolygonService;
import com.lailcs.service.TaskService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/** 契约 §4.5：多边形读写。全部写操作都要求 base_version（乐观锁）。 */
@RestController
public class PolygonController {

    private final PolygonService polygons;
    private final TaskService tasks;
    private final ParcelImportService imports;

    public PolygonController(PolygonService polygons, TaskService tasks, ParcelImportService imports) {
        this.polygons = polygons;
        this.tasks = tasks;
        this.imports = imports;
    }

    @PostMapping(value = "/api/v1/tasks/{taskId}/polygon-import", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ParcelImportService.ImportResult importPolygons(@CurrentUser AuthPrincipal principal,
                                                            @PathVariable UUID taskId,
                                                            @RequestParam("base_version") int baseVersion,
                                                            @RequestParam(name = "default_class", defaultValue = "0") int defaultClass,
                                                            @RequestParam(name = "dry_run", defaultValue = "true") boolean dryRun,
                                                            @RequestParam MultipartFile file) {
        return imports.importFile(principal, taskId, baseVersion, defaultClass, dryRun, file);
    }

    @GetMapping("/api/v1/tasks/{taskId}/polygons")
    public PolygonCollection list(@CurrentUser AuthPrincipal principal,
                                  @PathVariable UUID taskId,
                                  @RequestParam(required = false) Integer version,
                                  @RequestParam(required = false) String bbox,
                                  @RequestParam(name = "class_ids", required = false) String classIds,
                                  @RequestParam(name = "simplify", required = false) Double simplify,
                                  @RequestParam(required = false) Integer limit) {
        TaskRow task = tasks.getForView(principal, taskId);
        int v = TaskState.resolveReadableVersion(task, version);
        double tolerance = simplify == null ? 0 : Math.max(0, simplify);
        int max = limit == null ? 0 : Math.min(Math.max(limit, 0), 20000);
        return polygons.list(taskId, v, parseBbox(bbox), parseClassIds(classIds), tolerance, max);
    }

    @PostMapping("/api/v1/tasks/{taskId}/polygons")
    public ResponseEntity<PolygonWriteResult> create(@CurrentUser AuthPrincipal principal,
                                                     @PathVariable UUID taskId,
                                                     @Valid @RequestBody PolygonCreate body) {
        TaskRow task = tasks.getForEdit(principal, taskId, true);
        com.lailcs.common.TaskState.ensureAction(task, "edit_polygon");
        return ResponseEntity.status(HttpStatus.CREATED).body(polygons.create(taskId, body, principal.id()));
    }

    /**
     * 批量赋类 / 批量删除（[扩展]）。
     *
     * <p>整批只产生一个版本：框选 300 个图斑改成农田，版本链里出现的是 1 条
     * {@code change_type=update}，而不是 300 条——否则"版本追溯"这个卖点在批量操作下就没法看了。</p>
     */
    @PostMapping("/api/v1/tasks/{taskId}/polygons/batch")
    public BatchWriteResult batch(@CurrentUser AuthPrincipal principal,
                                  @PathVariable UUID taskId,
                                  @Valid @RequestBody PolygonBatch body) {
        TaskRow task = tasks.getForEdit(principal, taskId, true);
        com.lailcs.common.TaskState.ensureAction(task, "edit_polygon");
        return polygons.batch(taskId, body, principal.id());
    }

    @PatchMapping("/api/v1/polygons/{polygonId}")
    public PolygonWriteResult update(@CurrentUser AuthPrincipal principal,
                                     @PathVariable UUID polygonId,
                                     @Valid @RequestBody PolygonUpdate body) {
        UUID taskId = polygons.taskIdOf(polygonId);
        TaskRow task = tasks.getForEdit(principal, taskId, true);
        com.lailcs.common.TaskState.ensureAction(task, "edit_polygon");
        return polygons.update(taskId, polygonId, body, principal.id());
    }

    /** 契约 §4.5：DELETE 返回 200 + {version, deleted_id}，不是 204。 */
    @DeleteMapping("/api/v1/polygons/{polygonId}")
    public PolygonDeleteResult delete(@CurrentUser AuthPrincipal principal,
                                      @PathVariable UUID polygonId,
                                      @RequestParam(name = "base_version") int baseVersion,
                                      @RequestParam(required = false) String reason) {
        UUID taskId = polygons.taskIdOf(polygonId);
        TaskRow task = tasks.getForEdit(principal, taskId, true);
        com.lailcs.common.TaskState.ensureAction(task, "edit_polygon");
        return polygons.delete(taskId, polygonId, baseVersion, reason, principal.id());
    }

    private double[] parseBbox(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        String[] parts = text.split(",");
        if (parts.length != 4) {
            throw com.lailcs.common.ApiException.validationError("bbox 必须是 minLon,minLat,maxLon,maxLat", null);
        }
        double[] box = new double[4];
        for (int i = 0; i < 4; i++) {
            try {
                box[i] = Double.parseDouble(parts[i].trim());
            } catch (NumberFormatException e) {
                throw com.lailcs.common.ApiException.validationError("bbox 不是合法的数字", null);
            }
        }
        return box;
    }

    private List<Integer> parseClassIds(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        return Arrays.stream(text.split(",")).map(String::trim).filter(s -> !s.isEmpty())
                .map(Integer::valueOf).toList();
    }
}
