# 09-testing

> 正式测试报告：以下数字全部来自本机实跑（2026-12-09），可用 `docker compose up -d --build` + `mvn test` + `node tests/e2e-acceptance.mjs` 复现。

## 1. 测试范围与策略

| 层次 | 工具 | 数量 | 覆盖对象 |
| --- | --- | --- | --- |
| 后端单元测试 | JUnit 5（Maven surefire） | 43 | 状态机、JWT、契约常量、几何校验与导出格式、影像分辨率解析 |
| 后端接口级集成测试 | `@SpringBootTest(RANDOM_PORT)` + 真实 PG/Redis（库 `lailcs_it`） | 92 | 认证、任务、上传、版本、统计、导出、WebSocket、PDF、错误处理、加固、辐射归一化、质量门、变化证据 |
| 前端单元测试 | Vitest | 15 | 坐标换序（接口 `[lng,lat]` ↔ Leaflet `[lat,lng]`）、几何预校验、版本差异比较 |
| 端到端验收 | Node 脚本 `tests/e2e-acceptance.mjs` | 20 步 | 契约 §7 闭环 + 本轮新增模块（通知、审核问题、外业） |
| 数据库冒烟 | `db/smoke.sql` | 12 组断言 | 存储过程版本语义、乐观锁、统计 7 行补零 |

总计：**后端 135 条 + 前端 15 条 + 端到端 20 步 + 冒烟 12 组**。

## 2. 后端测试结果（`cd backend && mvn test`）

```
Tests run: 135, Failures: 0, Errors: 0, Skipped: 0
BUILD SUCCESS
```

逐类结果：

| 测试类 | 条数 | 关注点 |
| --- | --- | --- |
| `AuthIT` | 9 | 双 token、`expires_in=86400`、错误码统一、停用账号 |
| `TaskIT` | 13 | 任务名全局唯一、可见性（surveyor 404 / reviewer 全量）、分页过滤、submit 不改版本号 |
| `UploadIT` | 7 | 部分成功 `failed[]`、`?token=` 预览、删光回 pending、无影像启动推理 409 |
| `VersionIT` | 16 | 快照历史、`base_version` 乐观锁 409、类别 0/8/9 拦截、回退产生新版本、几何+类别一次提交只升一个版本 |
| `ProgressWsIT` | 3 | WS 首帧完整 Progress、无 token 4401、越权 4404 |
| `ReportIT` | 3 | PDF 内嵌中文字体 + 地图截图、状态门 409 |
| `ErrorHandlingIT` | 13 | 缺参 422、坏 JSON/UUID 422、错误 Content-Type 422、内部令牌 403、预览鉴权 |
| `RadiometryIT` | 4 | 直方图匹配重写底图、harmonized/方法/参考期落库、重复归一化幂等、审核中 409、空参考期/自比对 422 |
| `ChangeEvidenceIT` | 2 | 影像差分证据：同图两期支持度≈0、无变化片仍返回 `evidence` 节点 |
| `QualityGateIT` | 3 | 质量门四条规则落库且不阻断、重跑幂等、非参与人 404 |
| `HardeningIT` | 11 | 软删除进回收站/恢复、done 只归档、重复上传 `IMAGE_DUPLICATE`、批量单版本、审计日志、统计覆盖度、图斑简化+分页 |
| 其余 IT（变化置信度/调查工具/交付预检/测试影像生成） | 8 | `ChangeConfidenceIT` 4 + `SurveyToolsIT` 2 + `DeliveryPreflightIT` 1 + `MakeTifTest` 1 |
| `TaskStateTest` | 11 | 状态机合法/非法迁移、操作窗口 |
| `JwtServiceTest` | 6 | 往返、类型错、异地密钥、短密钥拒绝启动 |
| `ContractConstantsTest` | 9 | 存储过程错误码映射、BCrypt12、7 类枚举、亩换算 |
| `GeometryAndExportTest` | 14 | 几何校验、GeoJSON/Shapefile/KML 细节、RFC5987 文件名 |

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

另：2018→2022 建筑从 107 亩涨到 509 亩（UNetFormer 口径 319→805 亩），属跨时相辐射差异导致的分割漂移；其中"辐射差异"这一层已用像素级归一化处理（见 §8.2：增益比 1.10→1.01、结论置信度 0.685→0.733），但基期自身的错分类（2018 把旱地判成水体）不会被归一化修正，报告里仍要说明"变化监测的结论依赖基期分类质量"。

### 8.1 辐射可比性与变化置信度（P1-6 落地后重测）

上传影像时由 `ImageService.makePreview` 顺手算出**可见波段平均亮度**（`images.mean_luma`，0..1），
变化接口据此给两期影像一个辐射可比性判定，并把"置信度"从摆设变成可用的东西：

| 指标 | 实测值（同一组 2018/2022 航片、HRNet） |
| --- | --- |
| 基期平均亮度 | 0.6336 |
| 对比期平均亮度 | 0.6998 |
| 增益比 `gain_ratio`（对比/基期） | **1.1045** |
| 是否可比 `comparable` | true（阈值 0.8–1.25） |
| 结论置信度 `change_confidence` | **0.6846** |
| 主要转移的置信度 | 水体→建筑 0.6854；道路→建筑 0.6549；植被→道路 0.6077；**建筑→道路 0.4336（`low_confidence`）** |
| 告警 `warnings` | 无（变化占比 5.6% < 25%，时相差 4 年 > 1 年 —— 该项只在两期采集时间不同时触发） |

机制的三个要点（也是答辩时要讲清楚的）：

1. **亮度不是硬编码的 20%**，而是上传时从原始栅格抽样算出来的；`gain_ratio` 落在 0.8–1.25 之外即判定"不可比"，
   此时 `change_confidence` 会乘以 `min/max` 折扣（例如亮度差一倍则整体置信度打五折），并给出显式警告。
2. **每条类别迁移与每个变化片都带 `confidence` 与 `low_confidence`**：由两期图斑的 `confidence` 按相交面积加权取较小值
   （悲观估计）。人工绘制的图斑 confidence 为 null，按 1.0 计（人画的即认定）。
3. **低置信度不是"过滤掉"，而是"标出来"**：前端 `SurveyChangePage` 在结果头部显示"结论置信度 xx% · 亮度增益比"，
   低于 0.5 的迁移会渲染 `low_confidence`，让审核员决定是否采信，而不是让系统替人下结论。

### 8.2 像素级辐射归一化（直方图匹配）实测

`POST /api/v1/tasks/{id}/harmonize` 在**推理之前**逐波段做直方图匹配：对两期影像各抽样
（上限 200 万个像元，8 位 256 桶 / 16 位 4096 桶）算累积分布，把对比期每个桶映射到参考期同分位桶的灰度，
生成 LUT 后逐像元重写 GeoTIFF（保留 CRS、仿射、波段数与数据类型），再把 `images.file_path` 指向新文件、原图删除。
同一张影像重复归一化不会叠加（第二次增益≈1）。

同一组 Davis 2018/2022、HRNet、`min_area_m2=50`，"对齐前 / 对齐后"两次完整跑：

| 指标 | 对齐前（2022 原始） | 对齐后（2022 → 2018） | 基期 2018 |
| --- | --- | --- | --- |
| 逐波段均值 | 152.4 / 146.4 / 137.4 | 128.4 / 128.6 / 115.2 | 127.3 / 127.7 / 114.5 |
| 逐波段标准差 | 33.1 / 26.2 / 29.2 | 42.7 / 31.2 / 28.9 | 42.1 / 30.5 / 28.6 |
| 对比期平均亮度 `mean_luma` | 0.6998 | **0.6381** | 0.6336 |
| 增益比 `gain_ratio` | 1.1045 | **1.0071** | 1.0 |
| 变化片数 | 17 | 15 | — |
| 变化面积 | 91,561 m² | 160,534 m² | — |
| 水体→建筑 | 89,874 m²（conf 0.685） | 154,662 m²（conf 0.740） | — |
| 结论置信度 `change_confidence` | 0.6846 | **0.7328** | — |

结论要分两半讲，这也是本项最值得写进报告的地方：

1. **辐射这一半成功了**：三波段均值/标准差被拉到与基期几乎一致（128 vs 127、43 vs 42），增益比从 1.10 收敛到 1.01，
   `comparable` 判定为 true，结论置信度从 0.685 升到 0.733。也就是说"同地物因曝光/季节被分到不同类"这一层漂移被消掉了。
2. **假变化这一半没有消失，反而变大**：水体→建筑从 89,874 m² 涨到 154,662 m²。原因是**基期分类本身错了**——
   2018 那期把左上大片旱地/待建空地（低对比度、偏灰）判成了"水体"（2018 水体共 235,749 m²，占交集范围 14.5%），
   而 2022 同一区域是光伏板与新建厂区，判成建筑。两期对齐后 2022 更暗、对比更强，建筑类覆盖进一步扩大，
   于是这批"2018 判错的地"在对比里被放大成更大的迁移。
3. **因此归一化只应作为"消除成像差异"的手段，不能当作"消除假变化"的开关**。要压掉这类假变化，正确顺序是：
   先对基期做人工复核（把旱地改成裸地/农田）→ 再归一化 → 再比。或者让两期都用同一套辐射条件重新推理，
   代价是基期成果会被重写、版本链要留痕。

> 判据：归一化后 `radiometry.gain_ratio` 应在 1.0±0.1；若归一化后 `change_confidence` 反而下降，
> 说明"辐射对齐"与"分类可信度"不是同一件事——前者是输入处理，后者取决于模型在两期上的表现。

### 8.3 变化双证据：影像差分证据（A-1）

分类对比只说明"两期标签不同"，不说明"影像真的变了"。`GET /land-changes` 现在对每个变化片做一次
**影像差分证据**抽样：在变化片几何内最多取 1500 个像元，比同期两幅 GeoTIFF 的同名像元（三波段均值），
相对差 `|a-b| / max(a,b,1) > 0.25` 的像元占比即 `image_support`；≥ 0.25 判为"影像支持"。

2018 基期 vs 归一化 2022（`min_area_m2=50`）实测：

| 变化片 | 面积 m² | `image_support` | 判定 |
| --- | --- | --- | --- |
| 水体→建筑 #1 | 106,086 | 0.508 | supported |
| 水体→建筑 #2 | 48,165 | 0.701 | supported |
| 裸地→建筑 | 2,249 | 0.000 | unsupported |
| 植被→建筑 #1 | 1,015 | 0.163 | unsupported |
| 道路→建筑 #1 | 847 | 0.028 | unsupported |
| 植被→建筑 #2 | 552 | 0.135 | unsupported |
| 道路→建筑 #2 | 258 | 0.260 | supported |
| 道路→建筑 #3 | 211 | 0.018 | unsupported |
| 裸地→建筑 #2 | 163 | 0.000 | unsupported |
| 道路→建筑 #4 | 146 | 0.075 | unsupported |
| 水体→建筑 #3 | 137 | 0.000 | unsupported |
| 道路→建筑 #5 | 127 | 0.135 | unsupported |
| 裸地→建筑 #3 | 86 | 0.000 | unsupported |
| 道路→建筑 #6 | 77 | 0.181 | unsupported |
| 植被→建筑 #3 | 54 | 0.071 | unsupported |

结果级 `evidence = {threshold: 0.25, method: "pixel_diff", sampled_patches: 15, supported_patches: 3,
unsupported_patches: 12, supported_area_m2: 154510.18, unsupported_area_m2: 5665.57}`。

阈值敏感性（同一批 15 片、共 160,176 m²）。下表是**离线探针**（Python、固定 RNG、每片 1,500 点）算出的；
服务端实现换了抽样序列，同口径复跑 0.25 得到 **3 / 15**（逐片表里过线的是 0.508、0.701、0.260 三片），
差异只来自抽样点不同，不改变结论方向：

| 阈值 | 保留片数 | 保留面积 m² |
| --- | --- | --- |
| 0.15 | 10 / 15 | 157,329 |
| 0.20 | 8 / 15 | 156,427 |
| 0.25（默认，离线探针） | 5 / 15 | 155,652 |
| 0.25（服务端实测） | 3 / 15 | 154,510 |
| 0.30 | 3 / 15 | 154,510 |
| 0.40 | 0 / 15 | 0 |

两条结论：

1. **证据过滤擅长清噪**：12 个"标签抖了、影像没变"的碎块被拦下（5,666 m²，3.5%），
   剩下 3 片面积反而占 96.5%——说明变化面积从来不是均匀分布的，碎块多但占比小。
2. **证据过滤不负责抓标注错**：154,510 m² 的水体→建筑依然 supported（0.508 / 0.701），
   因为那片地**影像确实变了**（旱地→光伏板），错的是 2018 的类别标签。这类问题交给 §11.1 的基期质量门。
   所以 A-1 与 A-2 是互补的两种失败模式：A-1 回答"影像变了没有"，A-2 回答"基期标签像不像话"。
3. `image_support` 只在两期辐射可比时才有意义（不可比时同一片在 raw/harm 之间会从 0.01 跳到 1.00），
   因此判据是：先看 `radiometry.comparable`，再看证据；不可比时证据应视为参考而非结论。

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

## 11. 加固项验收（软删除 / 审计 / 批量 / 去重 / 覆盖度）

这一轮针对"像不像一个交付级系统"补了 11 处设计缺口，全部有代码 + 用例 + 实测：

| 缺口（加固前） | 现在的行为 | 证据 |
| --- | --- | --- |
| 删除任务 = 物理删除，多边形/版本随外键级联消失，误删无法挽回 | 软删除进回收站（`tasks.deleted_at`），30 天内可恢复；`done` 状态不允许删除，只能归档（`archived_at`） | `HardeningIT.deleteMovesToTrashAndRestoreBringsBack` / `doneTaskCannotBeDeletedButCanBeArchived` / `reviewingTaskDeleteIsSoft`；迁移 `db/09-hardening.sql` |
| 任务名全局唯一，删掉的名字永久占用 | 改成部分唯一索引 `uq_tasks_name_active ... WHERE deleted_at IS NULL`，回收站不占名 | 同迁移；`DELETE` 后可重建同名任务 |
| 分配人只是 `varchar(50)`，用户改名后分配关系漂移 | `tasks.assignee_id uuid REFERENCES users(id)`，`assignee` 降级为显示名缓存，用户名变更由触发器同步 | `HardeningIT.assigneeIsForeignKey`；`trg_users_username_sync` |
| 谁在什么时候改了哪个图斑，无从追溯 | `audit_logs` + `AuditInterceptor`（写操作与失败请求都记：账号、IP、request_id、结果码、detail），管理员 `GET /api/v1/audit-logs` 可查，前端"审计日志"页 | `HardeningIT.auditLogsRecordWrites`；实测 `tasks.create / tasks.delete / auth.login` 三条记录落库 |
| 批量改 50 个图斑要发 50 次 PATCH = 50 个版本，版本链不可读 | `POST /tasks/{id}/polygons/batch` 一次 `sp_commit_version` 只产生一个版本，全成功或全失败 | `HardeningIT.batchClassifySingleVersion` / `batchDeleteSingleVersion` / `batchValidation` |
| 同一张航片重复上传，占空间也污染统计 | 落盘后算 SHA-256，命中同任务已有影像 → 进 `failed[]`（`IMAGE_DUPLICATE`），并发同文件由唯一索引兜底 | `HardeningIT.duplicateUploadIsRejected` |
| 分类总面积与调查范围对不上（未分类面积占九成却看不出来） | `StatsOut` 增加 `uncovered_area_m2 / uncovered_area_mu / coverage_ratio`，按"调查范围修订 ∪ 任务 bbox"算覆盖率 | `HardeningIT.statsExposeCoverage` |
| 5000 图斑列表 1.5 s、导出全量进堆 | 列表支持 `simplify`（米制容差，先转 3857 再简化）+ `limit`；导出改 `FileSystemResource` 流式，实测 5000 图斑列表 79 ms、导出 94 ms | `HardeningIT.polygonListSupportsSimplifyAndLimit`；§9 性能表 |
| 双期影像成像条件不同，变化监测把亮度差当"盖楼" | `GET /land-changes` 返回 `warnings[]`：变化面积占共同覆盖 >25%、采集时间差 >1 年、分辨率差 >5% 都显式告警 | 实测 2018/2022 双期返回 2 条告警 |
| 双期影像亮度不同，分类结果跟着漂 | `POST /tasks/{id}/harmonize` 逐波段直方图匹配后重写 GeoTIFF，增益比实测 1.10 → 1.01，`images.harmonized`/`radiometry_method`/`radiometry_reference` 落库 | `RadiometryIT`（4 条）；§8.2 双期实测表 |

> 已补齐：像素级辐射归一化见 §8.2（`POST /tasks/{id}/harmonize`，直方图匹配 + 重写 GeoTIFF + `harmonized` 标记）。

## 11.1 基期质量门（A-2）

`POST /api/v1/tasks/{taskId}/quality-gate` 对**基期成果**做四项规则体检，结果写成
`review_issues(source='quality_gate', blocking=false)`，只提示、不阻断提交与交付：

| rule_code | 规则 | 阈值（建议 / 严重） |
| --- | --- | --- |
| `background_share` | 背景（未分类）占影像范围比例 | > 0.50 / > 0.70 |
| `class_share_dominant` | 单一类别占已分类面积比例 | > 0.45 / > 0.60 |
| `dominant_polygon` | 单个图斑占已分类面积比例 | > 0.15 / > 0.30 |
| `low_confidence_area` | 低置信度（<0.5）面积占已分类比例 | > 0.20 |

对 2018 基期实测（`summary = {severe: 3, warning: 0, info: 0, checked: 4,
coverage_ratio: 0.2301, weighted_confidence: 0.737}`）：

| rule_code | severity | 指标 | 说明 |
| --- | --- | --- | --- |
| `background_share` | severe | 0.7699 | 背景 77%（影像 1,621,066 m²，已分类 373,024 m²） |
| `class_share_dominant` | severe | 0.632 | 水体占已分类面积 63%（235,749 m²，平均置信度 0.79） |
| `dominant_polygon` | severe | 0.4278 | 单图斑占已分类 43%（159,594 m²，置信度 0.86） |
| `low_confidence_area` | — | 0.015 | 未触发（低置信度面积只占 1.5%） |

这条实测最值得写：**"水体占 63%"的图斑平均置信度是 0.79，低置信度规则完全抓不到**——
模型很确信地把旱地判成水体。能抓到它的只有"类别占比"这类结构性规则，这也说明质量门不能只依赖置信度。

工程约束（都已在用例里锁住）：

- 显式触发：只有用户点「运行自检」才写库，不在推理后自动跑，避免刚建的任务就冒出"5 个问题"。
- 幂等：同一任务重复运行先 `deleteOpenQualityGate` 再写，不会累积重复条目（`QualityGateIT.gateRerunIsIdempotent`）。
- 不阻断：`blocking=false`，自检条目不影响 `submit`/交付前检查的阻断判定（`QualityGateIT.gatePersistsFindingsWithoutBlocking` 末尾仍 `POST /submit` 200）。
- 权限：非参与人 404（不是 403，避免暴露任务是否存在），`QualityGateIT.gateRejectsOutsider`。
- 前端与人工问题分离：「待处理人工问题 (M) / 系统自检 (N)」分 tab 计数，自检条目只能"确认忽略"或"转为人工问题"。

## 12. 未覆盖与已知限制

- 50 张影像上限、200 MB 单文件上限：仅做了代码级校验，没有端到端用例。
- 并发写同一 `base_version`：只验证了串行下的 409，未做并发压测（k6 脚本存在但未纳入 CI）。
- GeoJSON > 100 MB 自动打包 zip：逻辑已实现，未用真实大数据集触发。
- 真模型 GPU 推理：本机无 NVIDIA，全部跑 CPU；CHANGES 中的耗时是 CPU 数字。
- 回收站 30 天物理清理：`TrashSweeper` 每天 03:20 跑，未做"等到过期"的时间旅行测试，只验证了 `expiredTrash` 的 SQL 条件。
- `docs/01~08`、`10` 仍为待填（本文件是唯一已完成的测试报告）。
- 辐射归一化只对齐灰度分布，**不修正基期分类错误**：实测对齐后水体→建筑反而从 89,874 m² 涨到 154,662 m²（2018 把旱地判成水体），详见 §8.2。
- 影像差分证据的阈值（0.25）与抽样数（每片 1500 点）是经验值：阈值敏感性见 §8.3，未在第二组数据上复核；且证据只在两期辐射可比时有意义。
- 基期质量门四项阈值（0.50/0.45/0.15/0.20）是按 Davis 一组数据定的，未做标定曲线；换数据集需要重新看阈值。
- 任务看板的拖拽只覆盖状态机允许的三条边（提交/通过/退回），"上传中→推理中"这类系统驱动的迁移不开放手动拖动。

## 13. 复现命令

```powershell
# 1) 起栈（首次会构建镜像）
./start.bat -NoOpen

# 2) 后端测试（需要主机能连 localhost:5432 与 localhost:6379；
#    DB_PASSWORD 必须是 .env 里那一个）
#    先建测试库（仓库与 compose 都不会自动建它，缺库时 IT 会报库不存在）：
#    docker exec lailcs-db-1 createdb -U lailcs lailcs_it
#    表结构与 db/01~13 由 IntegrationTestBase/DbInitializer 在首次运行时建齐
cd backend; mvn test

# 3) 前端测试
cd ../frontend; npm test

# 4) 端到端
cd ..; node tests/e2e-acceptance.mjs

# 5) 精度评估（LoveDA Val，需要 2.4 GB 数据与 models/*.onnx）
python scripts/eval-loveda-miou.py --limit 40 --quantize
```

## 14. 前端可用性（UX）改造

这一轮把"能用"抬到"顺手"：统一视觉语言 + 补齐交互缺口。九项改动与验收方式如下（无自动化 UI 测试框架，交互项按手工回归 + `tsc`/Vitest/e2e 兜底）。

| # | 改造 | 关键实现 | 验收 |
| --- | --- | --- | --- |
| 1 | 未保存守卫 | `beforeunload` + 捕获阶段拦截站内 `a[href]` 跳转；守卫条件 = 批量选择中 / 正在绘制图斑 / 审核确认弹窗打开 / 批量删除弹窗打开 | 有未确认选择时点导航会弹确认框，取消则留在原页 |
| 2 | 全局 ErrorBoundary | `App.tsx` 兜底 + `AppShell` 主内容区再包一层，`componentDidCatch` 打日志，fallback 提供"重试渲染/重新加载" | 手动抛错组件不再白屏 |
| 3 | 弹窗基础件 | `ui/Modal.tsx`：`role="dialog" aria-modal`、Esc 关闭、Tab 焦点陷阱、关闭后焦点回归、body 滚动锁计数、`topInset` | 键盘 Tab 不逃出弹窗；Esc 后焦点回到触发按钮 |
| 4 | 替换 `window.prompt` | `ui/InputDialog.tsx`（字数计数、必填校验、⌘/Ctrl+Enter 提交），批量删除原因改走它 | 删除批量图斑时弹统一对话框，取消不提交 |
| 5 | 列表三态 | `ui/Skeleton.tsx`（`TableSkeleton`/`CardSkeleton`）+ `ui/EmptyState.tsx`；任务列表 loading/error/empty 全替换 | 断网时显示"加载失败 + 重新加载"，筛选无结果显示"清除筛选" |
| 6 | 任务列表批量 | 全选/单选/卡片勾选、归档、恢复、删除（原因入审计）、指派责任人（含"取消指派"）、部分失败用 warning toast 点名 | 批量操作串行执行，失败逐条汇报，完成后列表自动刷新 |
| 7 | 审核键盘流 | `hooks/useKeyboardShortcuts.ts`：`j/k` 上下条、`a` 通过（二次确认）、`r` 退回（无意见时聚焦输入框）、`f` 跳到问题面板、`1–7` 改类目、`?` 说明面板 | 输入框/弹窗内不触发，`⌘/Ctrl` 组合键交给浏览器 |
| 8 | 长任务进度 | `components/InferenceProgress.tsx`：阶段、百分比、已用时、剩余时间（仅 `patches_total>0`）、取消并填原因、失败原文 + 重试 | 推理中断后刷新页面仍能恢复进度；取消有确认框 |
| 9 | 命令面板 | `components/CommandPalette.tsx`：`Ctrl/⌘+K`，任务（远程 200 条本地过滤）+ 按角色过滤的页面跳转，↑↓/Enter | 任意 Shell 页面可唤起，任务可直接跳转 |

视觉统一：`index.css` 补齐 `--gis-radius-*`、`--gis-space-*`、`--gis-shadow-*`、`--gis-focus`、`--gis-danger/success/warning`、`--gis-topbar-h`，并加全局 `:focus-visible` 焦点环；历史散落的 `#0E5A8A`/`#0B4970`/`#DCE2E9` 统一收敛到 `--gis-accent`/`--gis-accent-hover`/`--gis-border`。**弹窗遮挡约束**：地图编辑页的弹窗一律传 `topInset={48}`（等于顶栏高度），覆盖层从顶栏下方开始，撤销/重做/提交审核按钮始终可点——这是本轮用户明确提出的问题。

验证：`npx tsc --noEmit` → 0 错误；`npm test` → 15/15；`npm run build`（`VITE_USE_MOCK=false`）→ 6.90 s，产物含批量编辑/键盘快捷键/命令面板/守卫文案；部署后 `node tests/e2e-acceptance.mjs` → 20/20。

### 14.1 主题 token 体系（暗色重做，替换 `!important` 覆盖层）

**问题**：暗色模式此前是 `index.css` 里一串 `html.dark .bg-white { !important }`，只认得少数硬编码 hex。新页面只要用了 Tailwind `slate-*`、品牌蓝 `#0F4C81` 或图表里写死的 `#4B5563`，暗色下就出现白块、KPI 数字看不见（面积统计页的 `text-slate-900` 是典型）、看板整列发白。审计结果：**48 个源文件、2,112 处**硬编码颜色，且两套调色板并存。

**做法**：
1. 语义 token（`index.css` 的 `:root` / `html.dark`）：`--gis-canvas|surface|surface-raised|surface-subtle|surface-inset`、`--gis-border|border-strong`、`--gis-ink|ink-secondary|ink-muted`、`--gis-accent|accent-hover|accent-ink|accent-soft|on-accent`、`--gis-success|warning|danger`（含 `-soft`）、`--gis-overlay`、`--gis-chart-*`、`--gis-shadow-*`。深色值按 WCAG 对比度重新定过（浅色强调字用 `--gis-accent-ink`，深色按钮上的白字用 `--gis-on-accent`）。
2. `@theme inline` 把 token 映射成 Tailwind 工具类：`bg-surface` / `bg-subtle` / `bg-inset` / `bg-canvas`、`text-ink` / `text-ink-2` / `text-ink-3` / `text-accent-ink` / `text-on-accent`、`border-line` / `border-line-strong`、`bg-accent` / `hover:bg-accent-hover`、`text-success|warning|danger` 等。`inline` 保证工具类直接引用活变量，切换 `html.dark` 立即生效。
3. 全部 48 个文件按映射表机械替换（`bg-white`→`bg-surface`、`text-slate-900`→`text-ink`、`#B42318`→`bg-danger`…），删除整个 `html.dark .bg-white` 覆盖层；按钮/弹窗/表格/看板统一到同一套面/线/字层级。
4. 图表（ECharts）不能读 CSS 变量：新增 `utils/chartTheme.ts`（`chartTheme()` 读活变量 + `watchTheme()` 用 `MutationObserver` 监听 `html.dark` 切换），面积统计三张图与 `MiniStatsChart` 改用它，切主题即时重绘。Leaflet 内联 `stroke/fill` 同理用 `getComputedStyle` 读 token。
5. 防回归：`scripts/check-colors.mjs`（`npm run check:colors`）扫描 `src/**/*.{ts,tsx,css}`，出现 hex 色、Tailwind 调色板类（`slate-*`/`rose-*`…）或 `!important` 即失败退出；白名单仅 7 个数据语义文件（地类 7 色、Logo、图表 fallback、报告渲染、三份地图/矩阵 CSS）。

**验证**：`npm run check:colors` → 0 违规（改造前 2,455 处）；`tsc` 0；`npm test` 15/15；`build` 6.85 s，产物 CSS 中确认生成 `.bg-surface` / `.text-ink-2` / `.border-line` / `.bg-overlay` 并引用 `--gis-*`；部署后 `e2e` 20/20。

**复核补正（WCAG 实测）**：`--gis-ink-muted` 原先在 11–12px 小字上不达标（浅色 `#78818F`：surface 3.94 / subtle 3.57 / inset 3.41；深色 `#7E8B99` 在 subtle 上 4.34，均 < 4.5）。改为浅色 `#646D7A`（4.75 / 5.24 / 4.54）、深色 `#8E9BAA`（5.33 / 6.19 / 6.43）。同时删掉了 `@layer base` 末尾重复声明 `--gis-danger|success|warning` 的那组（同层后置会覆盖，改色时容易只改一处）。`check:colors` 用临时探针（`src/__color_probe.tsx` 写 `bg-slate-900`）实测会以退出码 1 拦下，说明守卫真在工作。

**已知限制**：没有 Playwright 截图回归，暗色只做了"类名/变量层面可证"的替换与人工抽查；后续新增页面若手写 hex，`npm run check:colors` 会在 CI 前置检查里拦下（尚未接入 CI，需手动跑）。

### 14.2 页面骨架三件套（页头 / 工具条 / 数据表）

**问题**：颜色统一之后，页面之间仍有"拼起来"的观感——页头字号从 15 到 20px、描述行位置不一、工具条有的两排有的三排、表格表头底色/行高/字号各写一遍、空态有的用虚线框有的只写一行灰字。差异本身有理由（列表页 ≠ 分析页 ≠ 看板），但**同一类页面的骨架**应该只有一套。

**做法**：抽三个骨架件，先把两个列表页迁上去做样板。

| 组件 | 约定 | 落点 |
| --- | --- | --- |
| `ui/PageHeader.tsx` | 标题 18px/600 → 计数 12px 等宽 → 描述 13px `ink-3` → 右侧动作 `h-8`；主按钮一屏最多一个 | 任务列表、回收站 |
| `ui/Toolbar.tsx` | 左槽放"改变结果集"的控件（搜索/筛选/范围），右槽放"改变呈现"的控件（排序/视图）；配套 `SearchInput`/`ToolbarSelect`/`ToolbarToggle` 统一 `h-8` | 任务列表、回收站 |
| `ui/DataTable.tsx` | 表壳 `rounded-xl + border-line + bg-surface`、表头 `bg-subtle + 11px + uppercase`、行线 `border-line`、hover `bg-subtle/60`、加载骨架、空态、错误重试、`footer` 放分页；导出 `tableShellClass/tableClass/theadClass/thClass/tdClass/trClass` 供手写表格复用 | 回收站（整页）、任务列表（表壳与表头类名） |

**验收（截图）**：无头 Edge + CDP 截图脚本 `frontend/scripts/screenshot-pages.mjs`（自建登录态，切换 light/dark），产物存 `docs/images/ux/`：

- `docs/images/ux/task-list-dark.png` —— 任务列表（暗色）：页头/状态页签/工具条/表头/行高同一节奏
- `docs/images/ux/recycle-bin-dark.png`、`docs/images/ux/recycle-bin-light.png` —— 回收站深浅两色：状态胶囊、时间列不换行、分页落表尾、提示条改为工具条左槽

验证：`tsc` 0、`check:colors` 0、`npm test` 15/15、build 9.04s、部署后 e2e 20/20。

**第二轮迁移（四个页面全部迁完）**：成果交付、审计日志、作业总览、任务看板从各自的 `survey-*` 旧类/手写骨架换成同一套件。

| 页面 | 骨架用法 | 保留的旧结构 |
| --- | --- | --- |
| 成果交付 `DeliveryCenterPage` | `PageHeader`（计数「N 项」）+ `Toolbar`（搜索 + 只看已通过审核）+ 卡片列表三态 | 卡片列表形态不变，只统一卡壳与字号 |
| 审计日志 `AuditLogPage` | `PageHeader` + `Toolbar`（动作前缀/账号 + 应用筛选）+ `DataTable`（8 列、等宽动作与请求 ID、结果码着色、分页在 `footer`） | 非 admin 分支的判断与文案未动 |
| 作业总览 `OperationsOverviewPage` | `PageHeader`（两个次要动作）+ 5 个 KPI 卡 + 一个"队列卡"（列头 + 搜索 + 行列表） | 队列过滤 `belongs()`、行跳转目标、逾期/阻断标记未动 |
| 任务看板 `BoardPage` | `PageHeader` + `Toolbar`（统计）+ 5 列看板 | 拖拽状态机、合法迁移判断、失败提示、`window.prompt` 退回原因**一行未改**，只换类名 |

这四页同时删掉了只为旧类服务的 `import './surveyWorkspace.css'`（该 CSS 仍被 `SurveyWorkspacePage` 等 6 个页面使用，文件本身保留）。

**第三轮：地图工作台的任务选择页**（`MapTaskPickerPage`，路由 `/maps`）。它原来是一个 `max-w-3xl` 的裸 `<ul>`：没有页头、没有表头、没有筛选，一屏只放得下 6 条任务，和列表页完全不像同一套系统。现在换成 `PageHeader`（地图编辑/地图审阅 + 「N 个任务」+ 角色化说明）+ `Toolbar`（搜索任务/责任人 + 状态下拉）+ `DataTable`（任务/状态/版本/影像/测区范围/更新时间/操作），分页放 `footer`；保留原有语义：只有 1 个任务时自动跳转、reviewer 打开审阅工作台、其他人打开编辑工作台、admin 重定向到归档。测区范围列固定 320px 且 `whitespace-nowrap`——260px 时经纬度会折成两行，行高忽高忽低。

**验收截图**：

- `page-maps-dark.png` / `page-maps-light.png`

验证：`tsc` 0、`check:colors` 0、build 7.19s、部署后 `e2e` 20/20。

**验收截图**（`docs/images/ux/`，无头 Edge + CDP 生成，脚本 `frontend/scripts/screenshot-routes.mjs`）：

- `page-deliveries-dark.png` / `page-deliveries-light.png`
- `page-audit-dark.png` / `page-audit-light.png`
- `page-operations-dark.png`（队列卡：列头 + 右侧搜索同排）
- `page-board-dark.png`（5 列等宽、列头计数徽章、卡片悬停）

验证：`tsc` 0、`check:colors` 0、`npm test` 15/15、build 12.31s、部署后 `e2e` 20/20。

已知限制：没有 React 组件级测试与 Playwright 视觉回归，交互项靠手工清单；审核键盘流只在 `/reviews/:id` 生效（该路由不套 `AppShell`，与 `Ctrl+K` 无冲突）。

### 14.3 浮层分层与"编辑草稿"（几何 + 类别一次提交）

**问题（用户实测反馈）**：① toast 浮在顶栏按钮和右侧检查器标签之间，把"撤销/重做/提交审核"和右栏 tab 压住；② 拖动顶点会**自动保存**——拖一次产生一个版本，而修改类别走另一个按钮，同一块地块的"边界 + 类别"被拆成两条版本记录；③ 用户评语："这种修法治标不治本"。

**浮层分层契约**（`frontend/src/components/ToastContainer.tsx`）：页面按三层管理，不再逐个加偏移。

| 层 | 成员 | 规则 |
| --- | --- | --- |
| 常驻层 | 顶栏、左侧工具栏、右侧检查器、底部状态条 | 永不被浮层覆盖 |
| 瞬时层 | toast | `fixed inset-x-0 bottom-14 z-[1250] mx-auto max-w-[420px] pointer-events-none`，落在画布底部居中、让开状态条 |
| 模态层 | `ui/Modal` | 遮罩从 `topInset` 开始（地图页传 48 = 顶栏高度），常驻层始终可点 |

**编辑草稿**（`frontend/src/components/map/GisMapCanvas.tsx` + `frontend/src/pages/MapEditorPage.tsx`）：

- 画布不再提交：`onGeometryCommit(feature, geometry, reason)` → `onGeometryDraft(feature, geometry, cause: 'vertex' | 'drag')`，`pm:edit` / `pm:dragend` 防抖 300ms 后只把几何写进页面草稿状态，**不发请求**。
- 右栏合成一块「修改」卡片：脏徽章（`未保存` / `未修改`）+ 两个状态胶囊（`边界 已调整/未改`、`类别 A → B/未改`）+ 自动带出的建议原因（可改写）+ `保存修改（生成 v${baseVersion+1}）` / `放弃`。
- 保存走原来的 `PATCH /api/v1/polygons/{id}`，一次带 `base_version + class_id + geometry + reason`：**只升一个版本、一条审计**。后端 `PolygonUpdate` 本来就支持三字段，未改接口。
- 草稿态保护：切换图斑前必须保存或放弃；`Ctrl/Cmd+Z` 在草稿脏时放弃草稿（不写库）；`beforeunload` 与站内跳转守卫把"草稿脏"也算作未保存；顶栏原来的「撤销/重做」是**版本级**操作，文案改为「回退一步/重做」以区分。
- 几何草稿的时序：`pm:edit` 是拖拽过程中的高频事件，走 300ms 尾防抖；`pm:dragend`/`pm:update`/`pm:vertex*` 这些"一次拖动结束"的事件**立即**落草稿，避免用户拖完马上点保存却提交到 300ms 前的旧几何。
- 批量与草稿互斥：进入批量编辑时若草稿脏，先放弃草稿并提示；批量提交成功后草稿状态一并清空——否则批量写库把版本推进了，旧草稿再保存一次会把批量结果覆盖掉（版本号合法，静默丢数据）。
- 顶点编辑仍按顶点数门控（>400 默认关闭）；手动「开启」时若顶点数 >4000 先弹确认（8,514 个顶点会生成上万句柄 DOM）。

**验证**：`tsc` 0、`check:colors` 0、`npm test` 15/15、`build` 8.26 s、部署后 `e2e` 20/20；三个无头脚本：

| 脚本 | 断言 |
| --- | --- |
| `frontend/scripts/verify-draft-drag.mjs <taskId>` | 改类别后只出现草稿态（`未保存`、`保存修改（生成 v2）`），**非 GET 请求为空** |
| `frontend/scripts/verify-vertex-draft.mjs <taskId>` | 拖顶点后 `边界 已调整` 立即出现、保存可点、无写请求；放弃后回到干净态（`VERDICT OK`） |
| `frontend/scripts/verify-batch-draft.mjs <taskId>` | 带草稿点「批量编辑」→ 草稿被放弃、toast 提示、无写请求（`VERDICT OK`） |

截图：`.tmp-out/editor-draft-dark.png`、`editor-vertex-draft-dark.png`、`editor-batch-draft-dark.png`；`frontend/scripts/screenshot-editor.mjs <taskId>` 用于人工核对浮层落点与面板形态。

### 14.4 地图编辑页为什么**不**套页面骨架

编辑页是**工作台**，不是"页面"：它占满视口、没有页面滚动条，页面骨架件（`PageHeader` 的 18px 标题 + 描述行、`Toolbar` 的整行筛选、`DataTable` 的表壳）在这里都会挤掉画布的可视高度。所以只对齐"词汇"，不套"骨架"：

| 维度 | 编辑页做法 | 与页面骨架的关系 |
| --- | --- | --- |
| 顶栏 | 48px 命令条：品牌 → 返回 → 任务名 → 状态 → 版本；右侧主题/语言、版本级回退、批量编辑、提交审核 | 不套 `PageHeader`；字号 13.5px 是紧凑档，与 `PageHeader` 的 18px 并存 |
| 左/右栏 | 264px / 316px 固定宽，分节用 `divide-y divide-line`，控件 `h-8` | 控件高度与 `Toolbar` 一致；分节标题用 `text-[11px] font-medium text-ink-3` |
| 右栏页签 | 下划线 tab（`border-b-2 -mb-px`，激活 `border-accent text-accent-ink`） | 与任务列表的状态页签同一套规则 |
| 空态 | 统一用 `ui/EmptyState`（虚线框 + 标题 + 说明） | 与列表页空态同一组件、同一语气 |
| 卡片 | 嵌套卡（「修改」「顶点编辑」、最近审核记录）用 `rounded-lg` + `bg-subtle`；页面级卡用 `rounded-xl` | 圆角按嵌套层级递减，不是每处各挑一个 |
| 浮层 | 三层契约见 §14.3 | — |

验证：`tsc` 0、`check:colors` 0、`build` 8.43 s、部署后 `/` 200；截图 `docs/images/ux/editor-workspace-dark.jpg`（未选中态：右栏空态为虚线卡）与 `docs/images/ux/editor-selected-dark.jpg`（选中态：「修改」卡 + 状态胶囊 + 保存按钮）。

### 14.5 组件拆分与查询失效收口（P1 / P3 / P4）

这次不动交互，只处理"一个文件太长、同一个东西抄多份"的债务。度量与结果：

| 项 | 改前 | 改后 |
| --- | --- | --- |
| `pages/ReviewWorkspacePage.tsx` | 2,489 行（内含 328 行审核问题面板 + 4 份问题常量） | 2,113 行（面板移到 `components/review/WorkspaceIssuesPanel.tsx`） |
| `pages/TaskPipelinePage.tsx` | 2,223 行（自检卡片 120 行内联） | 2,061 行（卡片移到 `components/pipeline/QualityGateCard.tsx`） |
| 问题分类/状态/严重级别常量 | `ReviewQueuePage` 与 `ReviewWorkspacePage` 各一份 | `constants/reviewIssues.ts` 一份 |
| `invalidateQueries` 手写点 | TaskPipeline 27、ReviewWorkspace 17 | TaskPipeline 10、ReviewWorkspace 7，全部走 `hooks/useTaskWorkspace.ts` |
| 本地时间/包围盒格式化 | 6 份时间函数 + 4 份 bbox 函数 | `utils/format.ts` 的 `formatDateTime` / `formatMonthDayTime` / `formatDateOnly` / `formatBBoxCompact` |

约定：

- **工作台组件只搬"纯展示 + 自己的数据流"**：`WorkspaceIssuesPanel` 和 `QualityGateCard` 各自持有自己的 mutation 与查询，页面只负责位置与回调；反过来，编辑页左右栏因为读写同一份草稿状态，暂不硬拆（拆了只是把 30 个 props 换个文件）。
- **失效统一走 `invalidateTaskWorkspace(queryClient, taskId)`**：它取 11 个 key 的并集，未挂载的查询不会重发请求；`['progress']`（WS 降级轮询）必须单独失效，不能扩散。
- **共享格式化函数只做截断**，不做时区换算：后端返回的 ISO 串已带本地时区偏移。

验证：`tsc --noUnusedLocals --noUnusedParameters` 0、`check:colors` 0、`vitest` 15/15、`build` 9.96 s、部署后 `e2e` **20/20**；截图 `docs/images/ux/review-workspace-dark.png`、`docs/images/ux/pipeline-gate-dark.png`；面板交互用 CDP 脚本点开「审核问题」页签，确认标题与「提交问题」按钮都在（`PANEL {"header":true,"submit":true}`）。

### 14.6 地图编辑页收口：草稿状态进 hook、左右栏拆组件（P1 收尾 / P2 第一批）

`MapEditorPage.tsx` 从 **2,566 行降到 2,191 行**，拆法是"先把状态收口，再拆视图"，而不是直接搬 JSX：

| 新增 | 职责 |
| --- | --- |
| `hooks/useEditorDraft.ts` | 草稿状态（`draftClassId` / `draftReason` / `draftGeometry` / `draftGeometryCause`）、`geometryDirty` / `classDirty` / `dirty`、默认原因 `suggestion` 的自动带出，以及 `selectClass` / `setReason` / `applyGeometry` / `clearGeometry` / `reset` |
| `components/editor/EditorLayersPanel.tsx` | 左栏 264px：底图与正射、7 类图层显隐与"仅看"、质检筛选、图斑级审核问题 |
| `components/editor/EditorModifyCard.tsx` | 右栏「修改」卡片：脏徽章与两个胶囊、顶点编辑开关、类目九宫格、原因输入、保存/放弃/删除 |

为什么这样拆：左右栏读写同一份草稿状态，直接拆会把 ~30 个 props 换个文件、耦合不变；状态先进 hook 之后，两个面板都只拿"自己需要的字段 + 回传意图"，页面里只剩组合逻辑。

顺带把 P2（手写 `<button>` → `ui/Button`）做了第一批：成果交付卡片的主/次操作与 GeoJSON/KML 导出、审核队列的「开始审核」。迁移后按钮高度（h-8）、圆角（6px）、hover 与 disabled 由组件统一，不再每处重复 6 个类名。

明确**不迁**的三类：地图工具栏（S/B/M/E 是 32px 方形图标按钮）、页签（下划线样式）、类目九宫格与顶点开关（有 `aria-pressed` 选中态，`Button` 没有 pressed 变体）。这三类是"专门的控件"，硬套通用按钮反而要覆写更多样式。

验证：`tsc --noUnusedLocals --noUnusedParameters` 0、`check:colors` 0、`vitest` 15/15、`build` 16.4 s、部署后 `e2e` **20/20**；三个编辑器验证脚本复跑全绿（`verify-vertex-draft` / `verify-batch-draft` / `verify-draft-drag`，均为 `writes=[]`、`VERDICT OK`）；截图 `editor-selected-dark.png`、`p2-archive-cards-dark.png`。

## 15. 全项目审计（2026-12-09）

四路只读审查（后端 / 数据库 / 前端 / 文档）+ 自测基线（`mvn test` 135、`vitest` 15、`e2e` 20、
`db/smoke.sql`、77 条后端路由与前端 92 处调用逐一核对、数据库 10 项完整性兜底查询）后修掉的问题：

| # | 位置 | 问题 | 修法 |
| --- | --- | --- | --- |
| 1 | `components/map/GisMapCanvas.tsx` | 点击处理器闭包捕获旧 `canEdit/toolMode`，切橡皮后点图斑不删 | 新增 `interactionRef` 每次渲染同步，处理器读 ref |
| 2 | `pages/MapEditorPage.tsx` + `EditorModifyCard` | 缩远抽稀（`simplify=2m`）时编辑/撤销会把抽稀几何写回，顶点被静默删掉 | 抽稀视图禁止草稿/橡皮/删除，卡片按钮禁用并说明原因 |
| 3 | `stores/undoStore.ts` | 只改类别时撤销也会提交 `before.geometry` | `update` 变体加 `geometryChanged`，仅在真改几何时带 geometry |
| 4 | `pages/MapEditorPage.tsx` | 保存 409 时清空几何草稿，手工修边丢失 | 失败只 invalidate，保留草稿 |
| 5 | `api/client.ts` | 401 只清 token 不清 user、不跳登录，留下"有头像没凭据"的空壳 | 清 token + session user 并 `location.replace('/login')` |
| 6 | `components/CommandPalette.tsx` | 面板打开时按 Ctrl+K 无法关闭 | 开着先关，其它弹窗打开时不抢 |
| 7 | `repo/ReviewIssueRepository.java` | JOIN 用 `p.id = i.feature_id`（行主键 vs 业务 ID）且 `(Double)` 强转 `real` 会崩 | 改 `p.feature_id/i.feature_id + task_id + valid_to IS NULL`，用 `Number.doubleValue()` |
| 8 | `config/DbInitializer.java` | 01/02 只在首次启动跑，存储过程修复到不了已有库 | 02 每次启动重放（`CREATE OR REPLACE`） |
| 9 | `db/02-procedures.sql` | 几何为 NULL 时 `ST_IsEmpty` 返回 NULL，落到 23502 变 500 | 显式 `v_geom IS NULL OR …` |
| 10 | `db/09-hardening.sql` | 每次启动 DROP+CREATE 唯一索引（锁表 + 唯一性空窗） | 改 `CREATE UNIQUE INDEX IF NOT EXISTS` |
| 11 | `db/13-perf-indexes.sql`（新增） | 缺"某任务当前版本"部分索引、审计按用户名/动作前缀查询无索引 | 三个索引 |
| 12 | `web/OperationsOverviewController`、`FieldDispatchBoardController` | 回收站任务仍计入总览与派工看板 | 查询加 `t.deleted_at IS NULL` |
| 13 | `web/ImageController.harmonize` | 参考期未做可见性校验，可拿别人的影像当基准 | `tasks.getForView(principal, referenceTaskId)` |
| 14 | `web/SurveyToolsController` | 并发保存调查范围唯一键冲突 → 500 | 捕获 `DuplicateKeyException` → 409 `SCOPE_CONFLICT` |
| 15 | `repo/TaskRepository` | status 拼 `{a,b}` 数组字面量，畸形输入 500 | 逐个 `?` 占位 |
| 16 | `pages/FieldChecksPage.tsx` | 未选任务时整页空白，无指引 | 加 `EmptyState`（选任务 / 切到"分派给我"） |
| 17 | `pages/AdminSettingsPage.tsx` | 用户界面泄漏契约文字「对接契约 §4.8 GET /users…」 | 换成面向用户的一句话 |

**明确记录、暂不修**（改动面或产品决策超出"检查"范围）：

1. `SeedConfig` 默认种子 `admin/admin123` 且启动日志打印明文口令——关掉会让演示账号消失，需先定部署策略；
2. 归一化在事务内"先换库再删原图"，中途失败可能出现库指向已删文件——应改为全部成功后再删 + `afterCommit`；
3. `TrashSweeper` 只回收 `{taskId}/` 目录，推理 geojson 与报告 PDF 落在根目录不回收；
4. CORS `*` + `allowCredentials(true)`、WS token 放 query——课程环境可接受，生产需收紧；
5. `/internal/**` 不进审计、内部 token 非常量时间比较；
6. 前端列表多数写死 `page_size`、影像预览 blob URL 未 `revoke`、部分查询无错误态；
7. 文档仍有历史遗留：`docs/00-项目说明.md` 与 `docs/00-backend-guide.md` 描述的是早期 Python 实现，`docs/01~05/07/08/10` 是 `## TODO` 空壳。

回归：`mvn test` **135/135**、`npm test` 15/15、`tsc --noUnusedLocals` 0、`check:colors` 0、
`e2e` 20/20、`verify-vertex-draft` / `verify-batch-draft` 均 `VERDICT OK`、
迁移重放后 `sp_commit_version` 含 NULL 几何分支、三个新索引均存在。

