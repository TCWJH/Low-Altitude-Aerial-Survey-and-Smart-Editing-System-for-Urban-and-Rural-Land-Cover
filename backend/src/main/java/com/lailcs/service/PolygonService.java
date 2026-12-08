package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.TextNode;
import com.fasterxml.jackson.databind.util.RawValue;
import com.lailcs.common.ApiException;
import com.lailcs.common.Classes;
import com.lailcs.config.AppProperties;
import com.lailcs.dto.AuthDtos.UserBrief;
import com.lailcs.dto.PolygonDtos.BatchWriteResult;
import com.lailcs.dto.PolygonDtos.PolygonBatch;
import com.lailcs.dto.PolygonDtos.PolygonCollection;
import com.lailcs.dto.PolygonDtos.PolygonCreate;
import com.lailcs.dto.PolygonDtos.PolygonDeleteResult;
import com.lailcs.dto.PolygonDtos.PolygonFeature;
import com.lailcs.dto.PolygonDtos.PolygonProps;
import com.lailcs.dto.PolygonDtos.PolygonUpdate;
import com.lailcs.dto.PolygonDtos.PolygonWriteResult;
import com.lailcs.dto.PolygonDtos.RestoreIn;
import com.lailcs.repo.PolygonRepository;
import com.lailcs.repo.PolygonRepository.FeatureRow;
import org.geotools.geojson.geom.GeometryJSON;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.Geometry;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.MultiPolygon;
import org.locationtech.jts.geom.Polygon;
import org.locationtech.jts.operation.valid.IsValidOp;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 多边形业务：查询某版本快照、增删改（全部经 sp_commit_version）、版本回退。
 *
 * <p>三条硬约定：
 * <ol>
 *   <li>写库只走 sp_commit_version —— 版本号、审计、历史行关闭都在存储过程里做；</li>
 *   <li>对外 ID 是 feature_id（跨版本稳定），不是 polygons 表的行主键 id；</li>
 *   <li>面积一律由 SQL 的 fn_area_m2 现算，Java 不参与。</li>
 * </ol>
 */
@Service
public class PolygonService {

    private final PolygonRepository polygons;
    private final TaskService taskService;
    private final AppProperties props;
    private final ObjectMapper json;

    public PolygonService(PolygonRepository polygons, TaskService taskService,
                          AppProperties props, ObjectMapper json) {
        this.polygons = polygons;
        this.taskService = taskService;
        this.props = props;
        this.json = json;
    }

    /** 查询某版本的全部有效图斑（可选 bbox / 类别过滤）。 */
    public PolygonCollection list(UUID taskId, int version, double[] bbox, List<Integer> classIds) {
        return list(taskId, version, bbox, classIds, 0, 0);
    }

    /**
     * 列表查询（支持简化与截断）。
     *
     * @param simplifyMeters 简化容差（米）；&gt; 0 时下发简化后的几何，面积仍由数据库按原始几何算
     * @param limit          最多返回条数；≤ 0 表示不限（导出、报告这类必须全量的场景传 0）
     */
    public PolygonCollection list(UUID taskId, int version, double[] bbox, List<Integer> classIds,
                                  double simplifyMeters, int limit) {
        List<PolygonFeature> features = new ArrayList<>();
        for (FeatureRow row : polygons.listByVersion(taskId, version, bbox, classIds, simplifyMeters, limit)) {
            features.add(toFeature(row, version));
        }
        return PolygonCollection.of(taskId, version, features);
    }

    public PolygonFeature one(UUID featureId, int version) {
        return polygons.findCurrent(featureId).map(r -> toFeature(r, version)).orElse(null);
    }

    /**
     * 批量赋类 / 批量删除：一次 {@code sp_commit_version} 落成一个版本。
     *
     * <p>为什么必须批量：逐块 PATCH 会让 500 个图斑产生 500 个版本、500 次快照复制，
     * 版本列表直接就废了；而且每块都要重新校验 base_version，前端得串行等 500 次往返。
     * 这里把 N 个 op 放在同一个 ops 数组里，由存储过程在一个事务里完成
     * （乐观锁只校验一次 base_version），affected_ids 汇总返回。</p>
     */
    @Transactional
    public BatchWriteResult batch(UUID taskId, PolygonBatch body, UUID userId) {
        if (body.featureIds() == null || body.featureIds().isEmpty()) {
            throw ApiException.validationError("feature_ids 不能为空", null);
        }
        if (body.featureIds().size() > 2000) {
            throw ApiException.validationError("一次最多处理 2000 个图斑", null);
        }
        boolean delete = "delete".equals(body.action());
        if (!delete && body.classId() == null) {
            throw ApiException.validationError("批量赋类必须提供 class_id", null);
        }
        List<String> ids = body.featureIds().stream().distinct().map(UUID::toString).toList();
        List<ObjectNode> ops = new ArrayList<>(ids.size());
        for (String id : ids) {
            ObjectNode op = json.createObjectNode();
            if (delete) {
                op.put("op", "delete");
                op.put("feature_id", id);
                op.put("reason", body.reason() == null ? "批量删除" : body.reason());
            } else {
                op.put("op", "update");
                op.put("feature_id", id);
                op.put("class_id", body.classId());
                op.put("clip", false);
                if (body.reason() != null) {
                    op.put("reason", body.reason());
                }
            }
            ops.add(op);
        }
        String changeType = delete ? "delete" : "update";
        String log = body.reason() != null && !body.reason().isBlank()
                ? body.reason() : (delete ? "批量删除 " + ids.size() + " 个图斑" : "批量赋类 " + ids.size() + " 个图斑");
        PolygonRepository.CommitResult result = commit(taskId, body.baseVersion(), changeType, log, userId, ops);
        List<PolygonFeature> features = new ArrayList<>();
        if (!delete) {
            for (String id : ids) {
                polygons.findCurrent(UUID.fromString(id)).map(r -> toFeature(r, result.version())).ifPresent(features::add);
            }
        }
        return new BatchWriteResult(result.version(), ids.size(), result.affectedIds(), features);
    }

    /** 新建图斑：ops=[{op:create,...}]，source 固定 manual、confidence 为 null。 */
    @Transactional
    public PolygonWriteResult create(UUID taskId, PolygonCreate body, UUID userId) {
        Geometry geom = validate(body.geometry());
        UUID featureId = UUID.randomUUID();

        ObjectNode op = json.createObjectNode();
        op.put("op", "create");
        op.put("feature_id", featureId.toString());
        op.put("class_id", body.classId());
        op.set("geometry", geometryNode(geom));
        if (body.reason() != null) {
            op.put("reason", body.reason());
        }
        op.put("clip", props.isClipEnabled());

        PolygonRepository.CommitResult result = commit(taskId, body.baseVersion(), "create",
                body.reason() == null ? "新建图斑" : body.reason(), userId, List.of(op));
        PolygonFeature feature = polygons.findCurrent(featureId)
                .map(r -> toFeature(r, result.version()))
                .orElseThrow(() -> ApiException.internalError());
        return new PolygonWriteResult(result.version(), feature, result.affectedIds());
    }

    /** 修改：class_id / geometry 至少一个；改后 source=manual，confidence 由存储过程保留。 */
    @Transactional
    public PolygonWriteResult update(UUID taskId, UUID featureId, PolygonUpdate body, UUID userId) {
        if (body.classId() == null && body.geometry() == null) {
            throw ApiException.validationError("class_id 与 geometry 至少要提供一个", null);
        }
        ObjectNode op = json.createObjectNode();
        op.put("op", "update");
        op.put("feature_id", featureId.toString());
        if (body.classId() != null) {
            op.put("class_id", body.classId());
        }
        if (body.geometry() != null) {
            op.set("geometry", geometryNode(validate(body.geometry())));
        }
        if (body.reason() != null) {
            op.put("reason", body.reason());
        }
        op.put("clip", props.isClipEnabled());

        PolygonRepository.CommitResult result = commit(taskId, body.baseVersion(), "update",
                body.reason() == null ? "修改图斑" : body.reason(), userId, List.of(op));
        PolygonFeature feature = polygons.findCurrent(featureId)
                .map(r -> toFeature(r, result.version()))
                .orElseThrow(() -> ApiException.internalError());
        return new PolygonWriteResult(result.version(), feature, result.affectedIds());
    }

    /** 删除：逻辑删除（写历史行关闭），旧版本仍可查。 */
    @Transactional
    public PolygonDeleteResult delete(UUID taskId, UUID featureId, int baseVersion, String reason, UUID userId) {
        ObjectNode op = json.createObjectNode();
        op.put("op", "delete");
        op.put("feature_id", featureId.toString());
        op.put("reason", reason == null ? "删除图斑" : reason);

        PolygonRepository.CommitResult result = commit(taskId, baseVersion, "delete",
                reason == null ? "删除图斑" : reason, userId, List.of(op));
        return new PolygonDeleteResult(result.version(), featureId);
    }

    /** 回退到历史版本：复制目标版本快照成新版本，历史不删。 */
    @Transactional
    public int restore(UUID taskId, int targetVersion, RestoreIn body, UUID userId) {
        return polygons.restore(taskId, body.baseVersion(), targetVersion, userId, body.reason());
    }

    // ---------------- 内部 ----------------

    private PolygonRepository.CommitResult commit(UUID taskId, int baseVersion, String changeType,
                                                  String changeLog, UUID userId, List<ObjectNode> ops) {
        try {
            ArrayNode arr = json.createArrayNode();
            ops.forEach(arr::add);
            return polygons.commit(taskId, baseVersion, changeType, changeLog, userId, json.writeValueAsString(arr));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw ApiException.internalError();
        }
    }

    /**
     * 几何校验（契约 §5.1）：只收 Polygon / MultiPolygon、非空、自相交算无效、
     * 面积为 0 无效、经纬度越界无效（前端 lat/lng 写反是最常见的错误）。
     */
    public Geometry validate(JsonNode geometry) {
        if (geometry == null || geometry.isNull()) {
            throw ApiException.validationError("geometry 不能为空", null);
        }
        String type = geometry.path("type").asText("");
        if (!"Polygon".equals(type) && !"MultiPolygon".equals(type)) {
            throw ApiException.validationError("geometry.type 必须是 Polygon 或 MultiPolygon", null);
        }
        Geometry geom;
        try {
            geom = new GeometryJSON().read(geometry.toString());
        } catch (Exception e) {
            throw ApiException.validationError("geometry 不是合法的 GeoJSON：" + e.getMessage(), null);
        }
        if (geom == null || geom.isEmpty()) {
            throw ApiException.geometryInvalid("几何为空");
        }
        IsValidOp check = new IsValidOp(geom);
        if (!check.isValid()) {
            throw ApiException.geometryInvalid("几何自相交或非法：" + check.getValidationError().getMessage());
        }
        if (geom.getArea() <= 1e-12) {
            throw ApiException.geometryInvalid("几何面积为 0");
        }
        var env = geom.getEnvelopeInternal();
        if (env.getMinX() < -180 || env.getMaxX() > 180 || env.getMinY() < -90 || env.getMaxY() > 90) {
            throw ApiException.validationError("经纬度越界：请确认坐标顺序为 [经度, 纬度]", null);
        }
        // 统一成 MultiPolygon（DB 列类型是 MultiPolygon）
        if (geom instanceof Polygon p) {
            return new GeometryFactory().createMultiPolygon(new Polygon[]{p});
        }
        if (geom instanceof MultiPolygon) {
            return geom;
        }
        throw ApiException.geometryInvalid("只支持面要素");
    }

    /**
     * JTS 几何 → GeoJSON 节点。仅供需要 JsonNode 的调用方（如地块导入）使用；
     * 列表查询走 {@link RawValue}、写库 ops 走 {@link TextNode}，都不经过这里。
     */
    public JsonNode geometryOf(Geometry geom) {
        try {
            return json.readTree(new GeometryJSON(7).toString(geom));
        } catch (Exception e) {
            throw ApiException.geometryInvalid("几何序列化失败");
        }
    }

    /**
     * JTS 几何 → GeoJSON 文本（保留 7 位小数，与 DB 查询精度一致）。
     *
     * <p>写数据库的 ops 走字符串：存储过程读的是 {@code v_op->>'geometry'}，把它当 JSON 文本解析，
     * 所以这里用 {@link TextNode} 而不是解析成 JsonNode——写路径不必为每次编辑付一次 parse。
     */
    private static TextNode geometryNode(Geometry geom) {
        try {
            return TextNode.valueOf(new GeometryJSON(7).toString(geom));
        } catch (Exception e) {
            throw ApiException.geometryInvalid("几何序列化失败");
        }
    }

    private PolygonFeature toFeature(FeatureRow row, int version) {
        // 直接透传 DB 里的 GeoJSON 文本（RawValue 写出时是原始 JSON，不会被二次转义）
        Object geom = new RawValue(row.geomJson());
        UserBrief modBy = row.modById() == null ? null : new UserBrief(row.modById(), row.modByUsername());
        PolygonProps props = new PolygonProps(row.featureId(), row.classId(), row.confidence(), row.source(),
                row.areaM2(), Math.round(row.areaM2() * Classes.MU_PER_M2 * 10000.0) / 10000.0,
                version, row.validFrom(), modBy, row.modifiedAt(), row.reason());
        return PolygonFeature.of(row.featureId(), geom, props);
    }

    /** 供 controller 做权限判断：按 feature_id 反查所属任务。 */
    public UUID taskIdOf(UUID featureId) {
        return polygons.taskIdOfFeature(featureId).orElseThrow(() -> ApiException.notFound("多边形"));
    }
}
