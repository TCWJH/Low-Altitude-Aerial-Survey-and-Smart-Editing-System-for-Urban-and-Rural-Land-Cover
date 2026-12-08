# 数据交接格式(A↔B↔C 的咬合点)

> 三个人的代码靠这三种数据结构咬合。**字段名和类型以本文档为准**,谁要改先在群里说。

## 1. 推理服务 → 业务后端(A 调 B 的接口)

`POST {INFERENCE_URL}/infer`(B 实现,A 调用):

```json
// 请求(A 生成 inference_id = inferences 表行 id,传给 B;B 不得自行生成!)
{ "task_id": "uuid", "image_path": "/data/uploads/{task_id}/{image_id}.tif", "inference_id": "uuid", "batch_id": null }

// 响应 202(切片数在这里,异步推理逐 patch 进行)
{ "inference_id": "uuid", "patches_total": 42, "status": "running" }
// ↑ 响应里的 inference_id 必须等于请求里那个(回显,不做校验来源)

// 失败 500
{ "detail": "模型加载失败: ..." }
```

每个 patch 完成后,B 往 Redis key/channel `infer:progress:{inference_id}` 发布:

```json
{ "type": "progress", "patches_done": 12, "patches_total": 42 }
```

推理结束后,B 调 A 暴露的**内部回调**(或 A 轮询):

```json
// A 提供给 B 的内部接口 POST /internal/infer/{inference_id}/done [容器网络内]
{ "batch_id": null, "features": { "type": "FeatureCollection", "features": [
    { "type": "Feature", "properties": { "class_id": 2, "confidence": 0.93, "source": "ai" },
      "geometry": { "type": "MultiPolygon", "coordinates": [[[...]]] } }
] } }
```

## 2. 矢量化输出 → 存储过程(B 实现 vectorize,D/A 消费,写单测)

`vectorize_service.mask_to_geojson()` 的返回值,直接喂 `sp_commit_version` 的 `p_features`:

```json
[{ "class_id": 3, "confidence": null, "source": "ai",
   "geometry": { "type": "MultiPolygon", "coordinates": ... } }]
```

- `class_id` 已经是 **SQL 编码 1..7**(mmseg 0..6 的 +1 偏移在这里做,只做这一次!)
- 坐标已经是**地理坐标 EPSG:4326**(像素→地理换算用 rasterio transform,在此层完成)
- 碎片合并(`unary_union`)也在此层完成——下游看到的必须是合并后的多边形

## 3. 业务后端 → 前端(C 消费的三种响应)

a) 多边形列表(FeatureCollection,properties 结构见 `app/schemas.py::PolygonProps`):

```json
{ "type": "FeatureCollection", "features": [
    { "type": "Feature",
      "geometry": { "type": "MultiPolygon", "coordinates": ... },
      "properties": { "feature_id": "uuid", "class_id": 2, "confidence": 0.93,
                      "source": "manual", "modified_by": null, "area_m2": 1050.23 } }
]}
```

b) 进度(REST 与 WebSocket 同构,C 一套渲染逻辑两处复用):

```json
{ "status": "running", "percent": 73.0, "patches_done": 31, "patches_total": 42 }
```

c) 统计(StatsRow[],`class_name` 由后端填充,C 不维护类名表):

```json
[{ "class_id": 2, "class_name": "建筑", "polygon_count": 87,
   "area_m2": 34210.55, "area_mu": 51.3158 }]
```

## 类别编码对照表(全组背下来)

| SQL class_id | 含义 | mmseg 输出 | 前端 colorMap |
|---|---|---|---|
| 0 | 忽略(不写库) | — | 0 |
| 1 | 背景 | 0 | 1 |
| 2 | 建筑 | 1 | 2 |
| 3 | 道路 | 2 | 3 |
| 4 | 水体 | 3 | 4 |
| 5 | 裸地 | 4 | 5 |
| 6 | 植被 | 5 | 6 |
| 7 | 农田 | 6 | 7 |
| 8 | 车辆(课设不产出) | — | 8 |
