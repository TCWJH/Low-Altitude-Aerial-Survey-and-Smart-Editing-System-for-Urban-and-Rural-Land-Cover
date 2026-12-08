# 09-testing

> 正式测试报告：以下数字全部来自本机实跑（2026-12-09），可用 `docker compose up -d --build` + `mvn test` + `node tests/e2e-acceptance.mjs` 复现。

## 1. 测试范围与策略

| 层次 | 工具 | 数量 | 覆盖对象 |
| --- | --- | --- | --- |
| 后端单元测试 | JUnit 5（Maven surefire） | 38 | 状态机、JWT、契约常量、几何校验与导出格式 |
| 后端接口级集成测试 | `@SpringBootTest(RANDOM_PORT)` + Testcontainers 同款真实 PG/Redis | 72 | 认证、任务、上传、版本、统计、导出、WebSocket、PDF、错误处理 |
| 前端单元测试 | Vitest | 15 | 坐标换序（接口 `[lng,lat]` ↔ Leaflet `[lat,lng]`）、几何预校验、版本差异比较 |
| 端到端验收 | Node 脚本 `tests/e2e-acceptance.mjs` | 20 步 | 契约 §7 闭环 + 本轮新增模块（通知、审核问题、外业） |
| 数据库冒烟 | `db/smoke.sql` | 12 组断言 | 存储过程版本语义、乐观锁、统计 7 行补零 |

总计：**后端 110 条 + 前端 15 条 + 端到端 20 步 + 冒烟 12 组**。

## 2. 后端测试结果（`cd backend && mvn test`）

```
Tests run: 110, Failures: 0, Errors: 0, Skipped: 0
BUILD SUCCESS
```

逐类结果：

| 测试类 | 条数 | 关注点 |
| --- | --- | --- |
| `AuthIT` | 9 | 双 token、`expires_in=86400`、错误码统一、停用账号 |
| `TaskIT` | 12 | 任务名全局唯一、可见性（surveyor 404 / reviewer 全量）、分页过滤、submit 不改版本号 |
| `UploadIT` | 7 | 部分成功 `failed[]`、`?token=` 预览、删光回 pending、无影像启动推理 409 |
| `VersionIT` | 13 | 快照历史、`base_version` 乐观锁 409、类别 0/8/9 拦截、回退产生新版本 |
| `ProgressWsIT` | 3 | WS 首帧完整 Progress、无 token 4401、越权 4404 |
| `ReportIT` | 3 | PDF 内嵌中文字体 + 地图截图、状态门 409 |
| `ErrorHandlingIT` | 13 | 缺参 422、坏 JSON/UUID 422、错误 Content-Type 422、内部令牌 403、预览鉴权 |
| 其余 IT（通知/审核问题/外业/建筑提取等） | 15 | 本轮合并的新模块 |
| `TaskStateTest` | 11 | 状态机合法/非法迁移、操作窗口 |
| `JwtServiceTest` | 6 | 往返、类型错、异地密钥、短密钥拒绝启动 |
| `ContractConstantsTest` | 9 | 存储过程错误码映射、BCrypt12、7 类枚举、亩换算 |
| `GeometryAndExportTest` | 12 | 几何校验、GeoJSON/Shapefile/KML 细节、RFC5987 文件名 |

> 注意：surefire 显式包含 `**/*IT.java`，否则 `mvn test` 会“看着全绿、其实接口用例一条没跑”。

## 3. 前端测试结果（`cd frontend && npm test`）

```
Test Files  2 passed (2)
Tests       15 passed (15)
```

覆盖：`bboxToLeafletBounds` / `bboxCenterLatLng` / `ringToLatLngs` 换序、`leafletLatLngsToGeoJSON` 自动闭合 + 7 位小数、`validatePolygonGeometry`（未闭合/顶点不足/自相交/退化）、`geometryIntersectsBBox`、`formatImageResolution`、`compareParcels`（新增/移除/类别/边界/来源置信度）。

## 4. 端到端验收（`node tests/e2e-acceptance.mjs`）

```
20/20 PASS
```

关键断言：三角色登录 → 建任务并指派 → 通知与「分配给我」筛选 → 上传 Davis 航片 → 规则法推理 `succeeded 2/2` → 面积分布 → 提交审核 → 审核员 66 图斑 → 图斑级问题阻断 approve（422）→ 整改 → 复核 → 通过 → 通知链 `approve/reject/assign`。

## 5. 推理精度（LoveDA Val 实测，`scripts/eval-loveda-miou.py --limit 40 --quantize`）

| 模型 | 权重 | 输入 | mIoU | 单裁剪耗时 | 说明 |
| --- | --- | --- | --- | --- | --- |
| HRNet-W32 (LoveDA) fp32 | 112.8 MB | 512×512 | **0.4933** | 269.7 ms | 官方发布权重，推荐默认 |
| HRNet-W32 int8（动态量化） | 30.6 MB（↓73%） | 512×512 | 0.4776（-1.6 点） | 888.3 ms | 体积换不来速度：CPU 上反量化开销 + 部分算子回退 fp32 |
| UNetFormer（课设自训）fp32 | 45 MB | 512×512 | 0.3246 | 111.8 ms | 仅 80 张切片 × 8 epoch，最快但精度最低 |
| UNetFormer int8 | 12.3 MB | 512×512 | 0.3233（-0.1 点） | 264.8 ms | 同上，int8 反而更慢 |

- 评估口径：LoveDA Val 的 Urban/Rural 各取 40 张 1024×1024，每张切 4 个 512 裁剪 → 每模型 **320 个裁剪**；忽略标注 0；`argmax+1` 与真值逐像素比。
- 结论：**精度与速度都指向 HRNet-W32 fp32 作为默认模型**；动态 int8 在这台 CPU 机器上无收益（`onnxruntime` 的 x86-64 量化 kernel 需要 `--quantize` 时的预处理与 AVX512-VNNI 才有优势），因此不纳入默认路径，仅作为“体积压缩”方案留档。
- 训练数据的类别映射与归一化见 `training/unetformer-course/train_unetformer.py`：`MEAN=(0.485,0.456,0.406)`、`STD=(0.229,0.224,0.225)`；LoveDA 原图 0 为忽略、1..7 对应模型通道 0..6。
- 完整 JSON（含混淆矩阵、逐类 IoU）：`reports/miou-with-int8.json`。

## 6. TTA 与三模型对比（Davis 航片，同图同口径，`total_m2=1,573,679`）

| 模型 | 耗时 | 图斑数 | 建筑 | 水体 | 植被 |
| --- | --- | --- | --- | --- | --- |
| `pixel`（规则法，无需权重） | 2 s | 66 | 664 亩 | 0 亩 | 0 亩 |
| `hrnet_w32_loveda` | 8 s | 188 | 565.6 亩 | 9.16 亩 | 10.13 亩 |
| `unetformer_loveda_course` | 10 s | 207 | 661.9 亩 | 15.06 亩 | 0 亩 |
| `hrnet` + TTA（4 翻转） | 18.1 s | 102 | — | 4.72 亩 | 16.22 亩 |

结论：TTA 让边缘碎片显著减少（188 → 102 图斑），代价约 2.3× 耗时；规则法“水体/植被恒为 0”说明纯规则法不可用于正式统计。

## 7. 建筑提取阈值敏感性（HD-Net，Davis 2022 航片，`min_area_m2=8`）

| 阈值 | 栋数 | 面积 | 单次耗时 |
| --- | --- | --- | --- |
| 0.30 | 26 | 20,816 m² | 31.9 s |
| 0.50 | 26 | 18,540 m² | 30.1 s |
| 0.70 | 26 | 16,182 m² | 29.5 s |

面积随阈值单调下降（-11% / -22%），栋数不变说明最小面积过滤比阈值更“硬”；课设演示推荐 0.5。

## 8. 变化监测（2018 vs 2022 双期 Davis 航片，HRNet，`min_area_m2=50`）

| 指标 | 数值 |
| --- | --- |
| 交集范围 | 1,621,065.8 m² |
| 变化面积 | 91,560.7 m²（17 块变化片） |
| 未变面积 | 61,553.9 m² |
| 未分类面积 | 1,467,951.3 m² |
| 主要转移 | 水体→建筑 89,873.8 m²；道路→建筑 1,519 m² |
| 同图自比对（假阳性对照） | **变化 0 块、变化面积 0 m²** |

两个必须写进报告的结论：

1. **假阳性为 0**：同一张影像建两个任务互比，`patch_count=0`、`changed_area_m2=0`，说明差异全部来自真实分类差异，不是浮点或矢量化误差。
2. **未分类面积占比高**（约 90%）：两期多边形没有铺满整幅影像（矢量化后小碎斑被过滤、AI 只覆盖部分区域），所以“变化面积”是**下界**，不是全域统计。要得到全域口径，需要先做“背景补全”或把未分类视为未变。

另：2018→2022 建筑从 107 亩涨到 509 亩（UNetFormer 口径 319→805 亩），两期影像亮度均值差约 +20%（`127.3/127.7/114.5` → `152.4/146.4/137.4`），属跨时相辐射差异导致的分割漂移；报告里应写成“变化监测对成像条件敏感，需要做辐射归一化或同源双期数据”。

## 9. 性能（5000 图斑合成任务，本机 32 核 / 16 GB）

| 操作 | 耗时 | 说明 |
| --- | --- | --- |
| `sp_commit_version` 写入 5000 图斑 | 240 ms | 单事务，含版本与审计 |
| `sp_recalc_task_stats`（5000 图斑） | 19 ms | 存储过程内聚合，Java 不算面积 |
| `GET /tasks/{id}/stats` | 29 ms | |
| `GET /tasks/{id}/polygons`（5000 要素 / 2.3 MB） | 79 ms | 优化前 1537 ms（逐行 `readTree`），改为 `RawValue` 透传 |
| `GET /tasks/{id}/export?format=geojson`（5000 要素 / 3.0 MB） | 94 ms | |

## 10. 可观测性

`GET /api/v1/health` → `{"status":"ok","service":"backend","version":"1.0.0"}`；
`GET /actuator/health` → `{"status":"UP"}`；
`GET /actuator/prometheus` → 23 KB 指标（`http_server_requests_seconds_count`、`jvm_memory_used_bytes`、`hikaricp_connections_active`、`process_uptime_seconds` 等）。

> 前端 nginx 的 `:3000` 只代理 `/api`，`/actuator/*` 必须直接访问 `:8000`。

## 10.1 CI（GitHub Actions，已实跑通过）

`.github/workflows/ci.yml` 在 `main` 上的第一次运行（run `48139102179`）三个 job 全绿：

| job | 内容 | 结果 |
| --- | --- | --- |
| 后端（JUnit 110 条） | Ubuntu runner + `postgis/postgis:15-3.3` + `redis:7.2-alpine` service，`mvn -B test` | ✅ success |
| 前端（Vitest 15 条） | `npm ci` → `npm test` → `npx tsc --noEmit` → `npm run build` | ✅ success |
| 端到端（contract §7 二十步） | 干净 runner 上 `docker compose up -d --build --wait` 后跑 `node tests/e2e-acceptance.mjs` | ✅ success |

这条证据的意义：不是只在我这台机器能跑——**换一台没有模型权重、没有数据库的干净 Linux 机器，从源码 build 也能 20/20 通过**。

## 11. 未覆盖与已知限制

- 50 张影像上限、200 MB 单文件上限：仅做了代码级校验，没有端到端用例。
- 并发写同一 `base_version`：只验证了串行下的 409，未做并发压测（k6 脚本存在但未纳入 CI）。
- GeoJSON > 100 MB 自动打包 zip：逻辑已实现，未用真实大数据集触发。
- 真模型 GPU 推理：本机无 NVIDIA，全部跑 CPU；CHANGES 中的耗时是 CPU 数字。
- `docs/01~08`、`10` 仍为待填（本文件是唯一已完成的测试报告）。

## 12. 复现命令

```powershell
# 1) 起栈（首次会构建镜像）
./start.bat -NoOpen

# 2) 后端测试（需要主机能连 localhost:5432 与 localhost:6379；
#    DB_PASSWORD 必须是 .env 里那一个，库名 lailcs_it 会自动建表）
cd backend; mvn test

# 3) 前端测试
cd ../frontend; npm test

# 4) 端到端
cd ..; node tests/e2e-acceptance.mjs

# 5) 精度评估（LoveDA Val，需要 2.4 GB 数据与 models/*.onnx）
python scripts/eval-loveda-miou.py --limit 40 --quantize
```
