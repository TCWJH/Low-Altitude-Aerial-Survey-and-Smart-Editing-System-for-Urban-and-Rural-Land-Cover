# 软件课设

低空航拍城乡地表覆盖智能调查与编辑系统（LAI-LCS）。调查员上传带坐标的航片，在地图上核对建筑、道路、水体等七类地表覆盖，修改图斑后交给审核员。审核通过的任务进入管理员归档视图，可导出面积表、图表和 GIS 成果。

本仓库整合小组成员的前端、Java 后端、推理服务、数据库脚本和课设文档。完整模式可在任务中选择 HRNet-W32 或课程复训的 UNetFormer，分别生成七类地表图斑，也可用 HD-Net 提取建筑候选供复核。基础模式使用 `pixel` 色彩和纹理基线。[模型来源、配置与验收](docs/航片模型与建筑提取.md) · [前端原项目](https://ai.studio/apps/7feef4dc-a1f9-4e29-8cb4-42aad6047268) · [小组后端原仓库](https://github.com/TCWJH/Low-Altitude-Aerial-Survey-and-Smart-Editing-System-for-Urban-and-Rural-Land-Cover) · [DroneSeg 参考项目](https://github.com/fahadsid1770/droneseg)

## 小组成员首次启动

### Windows

1. 安装并打开 **Docker Desktop**，等左下角显示引擎已运行。项目使用 Linux 容器，PostGIS、Redis、Java 和前端依赖由 Docker 准备。[Docker Desktop 官方安装说明](https://docs.docker.com/desktop/setup/install/windows-install/)
2. 在本仓库点绿色 **Code → Download ZIP**，右键 ZIP 选择 **全部解压**。打开解压后能看到 `docker-compose.yml` 的文件夹。用 Git 的同学也可以克隆仓库。
3. 双击 **`start-with-models.bat`** 使用两个七类分割模型和建筑提取。首次会校验并转换作者发布的 HRNet-W32、HD-Net 权重，同时下载小组发布的 UNetFormer 复训模型。只体验基础流程时可以双击 **`start.bat`**，直接启动 Compose。首次启动需要联网，保留窗口直到提示“软件课设已就绪”。脚本会在这台电脑生成独立的 `.env` 和数据卷。
4. 用调查员账号 **`surveyor1`**、密码 **`123456`** 登录。点“新建调查任务”，上传仓库 `测试数据` 里的 `.tif`，即可查看地图、绘图、分析和导出。打开本机页面后可将它收藏。[打开本机软件课设](http://127.0.0.1:3000/)

已有 Git 副本可先在项目目录运行 `git pull --ff-only`。用 ZIP 更新已有 Docker 项目时，沿用自己电脑原项目的 `.env`，并用原 Compose 项目名启动，以复用自己的数据卷。原部署电脑拥有完整原生运行环境时，可继续使用 `start-local.cmd`。小组新机器选择上面的 Compose 入口，源码包带齐构建文件和测试航片。

论文模型准备失败时，检查 Docker Desktop 以及 GitHub、Google Drive 和 PyTorch 下载地址的网络，重新运行 `start-with-models.bat`。项目基础模式仍可用 `start.bat` 启动，用于任务管理、规则分类、地图编辑、巡查、审核统计和成果交付。

### macOS 或 Linux

安装支持 `docker compose up --wait` 的 Docker Compose v2。解压或克隆仓库，在项目根目录执行 `cp .env.example .env`。填写独立的随机值 `DB_PASSWORD`、`JWT_SECRET`、`INTERNAL_TOKEN`，其中 `JWT_SECRET` 至少 32 个 ASCII 字符。执行 `bash start.sh --models` 启用论文模型，执行 `bash start.sh` 使用基础模式。安装了 PowerShell 7 的成员也可执行 `pwsh ./scripts/start-compose.ps1 -WithModels -NoOpen` 自动完成配置并检查服务。

每位成员的任务和影像保存在自己电脑的 Docker 数据卷。停止服务可在项目目录执行 `docker compose down`，再次运行启动脚本可继续工作。默认使用的本机端口为 3000、8000、8001、5432、6379。可用 `docker compose ps -a` 查看服务状态，或通过 `docker compose logs --tail 80` 查看启动失败的原因。[经前端访问数据库健康检查](http://127.0.0.1:3000/api/v1/health/db) · [推理服务健康检查](http://127.0.0.1:8001/infer/health)

将 HRNet 的 ONNX 文件放入 `models/` 后，原生 Windows 启动器会自动选择该模型。Compose 部署可在本机 `.env` 中设置 `MODEL_VARIANT=hrnet` 并重启。规则基线使用 `pixel`，模拟流程使用 `mock`。确认四波段文件的第 4 波段含近红外数据后，规则模式可设置 `PIXEL_FOURTH_BAND_NIR=true`。

## 顶栏业务模块

- **作业总览** 汇总当前账号可访问的调查任务，优先显示逾期事项、审核阻断和待核查项。点队列卡片筛选并直达任务、巡查或交付检查。独立的“分给我的巡查”入口也适用于只负责核查指定点位的同学。
- 一条完整的协作路径是计算并保存跨期对比，从变化地图创建巡查点，指派调查员和完成期限，收集现场结论，然后核对交付条件。研究与验收成员可以重新打开历史对比，查到当时所用的任务、成果版本和调查范围。

- **变化监测** 从同一地区两次调查任务中选择版本。系统在两期影像与已存调查边界的共同范围内叠加图斑，计算地类转移面积。背景、缺少分类的区域与同一期类别冲突单独显示。可为农田转建设用地或水域变化切换底图、定位地块，并下载巡查候选表或 GeoJSON。
- **建筑提取** 选择任务内的一景 GeoTIFF，用 HD-Net 生成候选。在影像上定位、筛选、排除或恢复轮廓，保存复核选择后可在任务统计页逐景查看栋数及面积，也可直接导出 GeoJSON 和 CSV。
- **外业巡查** 可从变化地图对一处疑似变化创建巡查点，也可在所属任务的影像上取点。按耕地、水域、建设用地等类别登记，记录优先级、现场结论和处理记录，按状态导出 CSV，供外出复查。
- **成果交付** 筛选已审核成果或工作稿，选择版本下载 ZIP。里面有图斑、分类面积表、中文 PDF 和带文件校验值的清单。存在调查边界时附质检图层，打包当前成果时可带上审核问题和巡查点。

在“变化监测”选中一条记录，地图默认显示双期卷帘。拖动分隔线，或用方向键调整卷帘滑块，可以在同一地图视野比较两期影像。关闭图斑覆盖后可集中查看底图。地类转移矩阵包含两期类别的面积、基期占比和净增减，点选发生变化的单元格会联动地图及巡查候选。较早的快照仍可查看当时保存的变化类别。

通过“外业巡查 → 巡查调度”查看七天的巡查安排、负责人工作量、逾期待办和未排期事项。有调度权限的成员可拖动待核查卡片或用“改期”选日期。点击事项可以查看原巡查点。

仓库附有同一片区的两张真实航片，可用于观察新增建设片区并检查地图对齐。[戴维斯双期航片](测试数据/戴维斯双期航片/使用说明.md)

变化成果可以命名保存。系统记录两期成果版本、各自的调查范围修订、巡查面积阈值和对比快照。打开已保存成果仍可查看当时的变化图斑、切换底图并导出。外业派单和现场结论分别记录修订，受派人可在“分给我的巡查”记录负责点位的结论。

“交付检查”按选定成果版本核对图斑、审批状态、调查范围、未关闭的审核问题和待核查的巡查点。当前已审批版本通过条件后可下载已核验 ZIP。缺口、越界和重叠面积列入检查结果，供验收人员按项目容差复核。历史版本可下载工作稿。

在单个任务点“导入与交付”，可预览 QGIS 等工具导出的 WGS 84 GeoJSON。面要素从 `class_id` 或 `cls_id` 读取类别，缺失时可选默认类别。文件通过几何和影像范围校验后可以分批追加。重复几何会被跳过，一批新增图斑写入一个新版本。

## 用样片验收

1. 以调查员身份新建任务并上传 [Davis 航片](测试数据/Davis-USGS-NAIP.tif)，等待预览后开始分析。
2. 进度完成后进入地图编辑，修改一块图斑的类别，保存，查看更新后的版本与面积。
3. 提交审核后以审核员登录，在审核工作台批准；管理员在归档中查看对应任务。
4. 在统计页下载 CSV 或 PNG。CSV 可用 WPS 表格查看，GeoJSON、KML 或 Shapefile 可用 GIS 工具查看。

另有 [五张蒙特雷湾测试航片](测试数据/蒙特雷湾测试航片/)。01、02 为相邻农田，可放入同一个任务检查拼接处的田界。03 可练习建筑和道路编辑，04 可练习湿地覆盖质检，05 可练习海岸线勾绘与分类面积导出。[场景预览和测试步骤](测试数据/蒙特雷湾测试航片/使用说明.txt)

### 人工调查、质检与交付

- 在任务详情上传地理配准的 GeoTIFF 后，调查员可点“开始人工绘图”。传齐影像后确认进入编辑器，沿地块落点，闭合后选择类别保存。系统为每次保存记录版本。
- 打开“调查范围与质检”，沿实际作业区描边，或从一景影像的边界开始。保存后选择图斑版本，运行质检，在地图上定位漏绘、重叠和越界区域。覆盖率使用范围内图斑的并集面积，范围修订和图斑版本分别记录。
- 在“版本对比”选择基准及对照版本，按变更类型筛选，点清单定位。调查员可在可编辑任务中填写原因，把历史版本恢复为新的工作版本。
- 在“调查报告”选择版本，勾选是否附上图斑分布图，生成并下载 PDF，可用 WPS 或浏览器打开。PDF 的分类面积按图斑汇总。
- 上述工具使用真实后端和 PostGIS。在已有库上启动新版后端会自动创建调查范围表。自管数据库且关闭自动初始化时，请执行 `db/03-survey-areas.sql`。

## 质量与实测数据

全部数字来自本机实跑，命令与逐项明细见 [测试报告](docs/09-testing.md)；
交接请看 [今晚改动说明（2026-12-09）](docs/handover-2026-12-09.md)。

| 项目 | 结果 | 复现命令 |
| --- | --- | --- |
| 后端单元 + 接口集成测试 | **135 条全绿**（`Tests run: 135, Failures: 0, Errors: 0`） | `cd backend; mvn test`（需 `lailcs_it` 库与 `DB_PASSWORD`） |
| 前端单元测试 | **15 条全绿**（坐标换序、几何预校验、版本差异） | `cd frontend; npm test` |
| 端到端验收 | **20/20 PASS**（三角色、通知、指派、审核阻断、巡查） | `node tests/e2e-acceptance.mjs` |
| 数据库冒烟 | `SMOKE OK: v1=3 v2=3 v3=2 回退=v4(3)` | `psql -f db/smoke.sql` |
| LoveDA Val 精度（HRNet-W32 fp32，推荐默认） | **mIoU 0.4933**（320 个 512 裁剪，269.7 ms/裁剪） | `python scripts/eval-loveda-miou.py --limit 40` |
| LoveDA Val 精度（HRNet-W32 int8） | 0.4776（体积 30.6 MB，但 CPU 上更慢，不设为默认） | 同上，`--quantize` |
| LoveDA Val 精度（UNetFormer 课设自训） | 0.3246 / int8 0.3233（80 张切片 × 8 epoch，欠训练） | 同上 |
| 5000 图斑列表查询 | **79 ms**（优化前 1537 ms，几何改为 `RawValue` 直传） | 见测试报告 §9 |
| 5000 图斑统计 | 29 ms（存储过程内聚合，Java 不算面积） | 同上 |
| 监控指标 | `/actuator/prometheus` 23 KB（JVM、HikariCP、HTTP 直方图） | `curl 127.0.0.1:8000/actuator/prometheus` |
| 回收站 / 软删除 | 删除进回收站 30 天可恢复，`done` 只归档不删除；任务名不因回收站被永久占用 | `HardeningIT`（11 条） |
| 审计日志 | 每次写操作与失败请求落 `audit_logs`，管理员 `GET /audit-logs` 可查（账号/IP/request_id/结果码） | 前端「审计日志」页（仅管理员） |
| 变化监测可信度 | 上传即测两期平均亮度，迁移级置信度按面积加权；亮度增益比越界（实测 1.10 属正常）时整体置信度按 min/max 打折并告警 | `ChangeConfidenceIT`（4 条）；界面见「变化监测」页结论置信度 |
| 批量编辑 | 一次 `POST /tasks/{id}/polygons/batch` 只产生一个版本，最多 2000 个图斑 | `HardeningIT.batchClassifySingleVersion` |
| 像素级辐射归一化 | 逐波段直方图匹配后重写 GeoTIFF：双期逐波段均值 152/146/137 → 128/129/115（基期 127/128/115），增益比 1.10 → **1.01**，结论置信度 0.685 → **0.733** | `RadiometryIT`（4 条）；实测表见测试报告 §8.2 |
| 上传去重 | 同任务重复上传同一 SHA-256 → `failed[]` 里 `IMAGE_DUPLICATE` | `HardeningIT.duplicateUploadIsRejected` |
| 覆盖度 | 统计返回 `uncovered_area_m2` / `coverage_ratio`，能看出"只调查了一小块" | `HardeningIT.statsExposeCoverage` |
| 变化双证据（A-1） | 每个变化片抽样比对两期影像：15 片里 3 片影像真的变了（占 96.5% 面积）、12 片是标签抖动（5,666 m²）；阈值敏感性见报告 §8.3 | `ChangeEvidenceIT`（2 条） |
| 基期质量门（A-2） | 四项结构性规则（背景占比/单类占比/最大图斑/低置信度）写 `review_issues(source=quality_gate)`，不阻断流程；实测 2018 基期报出"水体占已分类 63%、平均置信度 0.79"这种低置信度规则抓不到的问题 | `QualityGateIT`（3 条）；§11.1 |
| 任务看板 | 按状态分五列拖拽（提交/通过/退回），非法迁移弹回并说明原因 | 前端 `/board` |
| 前端可用性 | 九项交互改造：未保存守卫、两层 ErrorBoundary、统一 Modal（Esc/焦点陷阱/回归/滚动锁）、`InputDialog` 取代 `window.prompt`、列表三态、列表批量操作、审核键盘流（j/k/a/r/f/1–7/?）、推理进度与取消、`Ctrl+K` 命令面板；弹窗 `topInset` 让出顶栏，不再遮挡撤销/提交按钮 | `tsc` 0、Vitest 15、e2e 20/20；报告 §14 |
| 主题 token（暗色重做） | 删掉 `html.dark .bg-white { !important }` 覆盖层，改用 light/dark 双套语义 token + `@theme inline`；48 个文件 2,112 处硬编码色收敛为 0；ECharts/Leaflet 经 `chartTheme()` 跟随主题重绘；`npm run check:colors` 防回归 | `check:colors` 0 违规、`tsc` 0、Vitest 15、e2e 20/20；报告 §14.1 |

- **TTA**：推理请求可带 `"tta": true`，对 4 个翻转分别推理再平均（约 2.3× 耗时，图斑碎片 188→102）。后端不再对学习型模型强制关闭该开关。
- **模型按需加载**：`/infer/health` 返回 `models[]`，不可用的权重返回 503「所选地表分割权重未安装或无法加载」，不会静默降级。
- **CI**：`.github/workflows/ci.yml` 分三个 job——后端 `mvn test`（GitHub Actions 起 PostGIS + Redis service）、前端 `npm test` + `tsc --noEmit` + 构建、端到端 `docker compose up --build --wait` 后跑 `tests/e2e-acceptance.mjs`。**三个 job 已在 `main` 上实跑全绿**（run `48139102179`），即干净 Linux 机器从源码构建也能 20/20 通过。

## 开发与协作

本次整合基于小组后端提交 `23dc7ad`，保留前端同学提供的工作台和本地联调后的编辑、进度与导出修复。后续提交从本仓库的整合版本开始。[查看原始后端提交](https://github.com/TCWJH/Low-Altitude-Aerial-Survey-and-Smart-Editing-System-for-Urban-and-Rural-Land-Cover/commit/23dc7ad81c4189429c55df6ea29711bf5533adc1)

| 目录 | 主要内容 |
| --- | --- |
| [frontend](frontend/) | React、TypeScript、Vite、Leaflet 和 ECharts，含真实 API 客户端和前端演示模式 |
| [backend](backend/) | Java 17、Spring Boot、认证、任务、空间编辑、版本、审核与导出 |
| [inference](inference/) 和 [training](training/) | Java 像素分类、模拟流程与单独的 LoveDA 训练配置 |
| [db](db/) | PostgreSQL / PostGIS 建表、版本和面积计算函数 |
| [docs](docs/) 和 [docs/team](docs/team/) | 课设说明、接口契约、分工和交接文档 |
| [scripts](scripts/) 和 [tests](tests/) | 启动与流程验收相关脚本 |

- 前端热更新步骤见 [前端开发说明](frontend/README.md)。前后端联调以 [接口契约](docs/00-api-contract.md) 和当前 Java Controller 为依据。
- 新功能的页面交互、接口建议和验收场景见 [地表覆盖调查功能扩展与前端开发方案](<docs/软件课设 地表覆盖调查功能扩展与前端开发方案.docx>)。
- 建议在各自的功能分支开发，以 Pull Request 合并到主分支。在 PR 中写明修改入口、触及的接口及可复现的验收步骤。Java 集成测试会清空测试库的业务表，只能连接独立的测试数据库，例如 `lailcs_it`。
