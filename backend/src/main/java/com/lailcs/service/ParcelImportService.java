package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.common.Classes;
import com.lailcs.common.TaskState;
import com.lailcs.repo.PolygonRepository;
import com.lailcs.security.AuthPrincipal;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;

@Service
public class ParcelImportService {
    private static final long MAX_BYTES = 5L * 1024 * 1024;
    private static final int MAX_FEATURES = 500;
    private static final int MAX_VERTICES = 150_000;
    private static final Set<String> SUPPORTED_CRS = Set.of("epsg:4326", "urn:ogc:def:crs:epsg::4326",
            "urn:ogc:def:crs:ogc:1.3:crs84", "ogc:crs84");
    private final ObjectMapper json;
    private final TaskService tasks;
    private final PolygonService geometry;
    private final PolygonRepository polygons;

    public record ClassCount(int classId, int count) {}
    public record ImportResult(int version, int accepted, int duplicates,
                               List<ClassCount> classes, JsonNode preview) {}

    public ParcelImportService(ObjectMapper json, TaskService tasks, PolygonService geometry,
                               PolygonRepository polygons) {
        this.json = json;
        this.tasks = tasks;
        this.geometry = geometry;
        this.polygons = polygons;
    }

    @Transactional
    public ImportResult importFile(AuthPrincipal principal, UUID taskId, int baseVersion, int defaultClass,
                                   boolean dryRun, MultipartFile file) {
        if (defaultClass != 0 && !Classes.isValid(defaultClass)) {
            throw ApiException.validationError("请为缺少类别的图斑选择 1–7 中的类别", null);
        }
        var task = tasks.getForEdit(principal, taskId, !dryRun);
        TaskState.ensureAction(task, "edit_polygon");
        if (task.currentVersion() != baseVersion) {
            throw ApiException.versionConflict();
        }
        var operations = readOperations(file, defaultClass);
        var all = json.createArrayNode().addAll(operations);
        var changes = json.createArrayNode();
        var preview = json.createObjectNode();
        preview.put("type", "FeatureCollection");
        var features = preview.putArray("features");
        var counts = new TreeMap<Integer, Integer>();
        int duplicates = 0;
        for (var check : polygons.checkImport(taskId, all.toString())) {
            if (!check.intersectsImagery()) {
                throw inputError(check.number(), "与已上传影像没有面积交叠。请核对坐标系及所选任务");
            }
            if (check.duplicate()) {
                duplicates++;
                continue;
            }
            var op = operations.get(check.number() - 1);
            int classId = op.path("class_id").asInt();
            counts.merge(classId, 1, Integer::sum);
            changes.add(op);
            if (dryRun) {
                var feature = features.addObject();
                feature.put("type", "Feature");
                feature.set("geometry", op.get("geometry"));
                feature.putObject("properties").put("class_id", classId);
            }
        }
        int version = baseVersion;
        if (!dryRun && !changes.isEmpty()) {
            version = polygons.commit(taskId, baseVersion, "create",
                    "批量导入 GeoJSON，新增 " + changes.size() + " 个图斑，跳过 " + duplicates + " 个重复图斑",
                    principal.id(), changes.toString()).version();
        }
        return new ImportResult(version, changes.size(), duplicates,
                counts.entrySet().stream().map(e -> new ClassCount(e.getKey(), e.getValue())).toList(),
                dryRun ? preview : null);
    }

    private List<ObjectNode> readOperations(MultipartFile file, int defaultClass) {
        if (file.isEmpty() || file.getSize() > MAX_BYTES) {
            throw ApiException.validationError("请选择 5 MB 以内的 GeoJSON 文件", null);
        }
        JsonNode collection;
        try (var input = file.getInputStream()) {
            collection = json.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .readTree(input);
        } catch (IOException e) {
            throw ApiException.validationError("文件内容无法解析为 GeoJSON", null);
        }
        if (collection == null || !collection.isObject()) {
            throw ApiException.validationError("请选择 GeoJSON FeatureCollection 文件", null);
        }
        JsonNode features = collection.path("features");
        if (!"FeatureCollection".equals(collection.path("type").asText()) || !features.isArray()
                || features.isEmpty() || features.size() > MAX_FEATURES) {
            throw ApiException.validationError("请选择包含 1–500 个面要素的 GeoJSON FeatureCollection", null);
        }
        if (collection.hasNonNull("crs")) {
            var name = collection.path("crs").path("properties").path("name").asText().toLowerCase(Locale.ROOT);
            if (!SUPPORTED_CRS.contains(name)) {
                throw ApiException.validationError("请先将 GeoJSON 重投影到 WGS 84（EPSG:4326）", null);
            }
        }
        List<ObjectNode> operations = new ArrayList<>();
        int vertices = 0;
        for (JsonNode feature : features) {
            int number = operations.size() + 1;
            if (!"Feature".equals(feature.path("type").asText())) {
                throw inputError(number, "需要 GeoJSON Feature");
            }
            var props = feature.path("properties");
            var field = props.hasNonNull("class_id") ? props.get("class_id") : props.path("cls_id");
            int category = field.isMissingNode() || field.isNull() ? defaultClass
                    : field.asText().matches("[1-7]") ? field.asInt(-1) : -1;
            if (!Classes.isValid(category)) {
                throw inputError(number, "请提供 1–7 的 class_id／cls_id，或为未分类要素选择默认类别");
            }
            try {
                var surface = geometry.validate(feature.get("geometry"));
                vertices += surface.getNumPoints();
                if (vertices > MAX_VERTICES) {
                    throw ApiException.validationError("要素顶点总数超过 150,000，请在 GIS 中简化或分批导入", null);
                }
                ObjectNode op = json.createObjectNode();
                op.put("op", "create");
                op.put("class_id", category);
                op.set("geometry", geometry.geometryOf(surface));
                op.put("reason", "外部 GeoJSON 导入");
                op.put("clip", false);
                operations.add(op);
            } catch (ApiException e) {
                throw inputError(number, e.getMessage());
            }
        }
        return operations;
    }

    private static ApiException inputError(int number, String message) {
        return ApiException.validationError("第 " + number + " 个要素：" + message, null);
    }
}
