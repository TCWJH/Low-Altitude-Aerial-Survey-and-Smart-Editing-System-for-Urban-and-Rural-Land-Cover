# 技术栈变更：后端与推理服务改为 Java（2026-12-06）

> 本文是"全部都要是 Java"这项工作的事后说明与交接口径。
> **契约（`docs/00-api-contract.md`）、数据库（`db/*.sql`）、存储过程行为完全没变** ——
> 变的是实现语言与工程结构。旧的 Python 任务书/分工方案里的**模块划分仍然成立**，
> 但文件路径、构建命令、依赖以本文为准。

---

## 1. 为什么会变

原锁定技术栈是 Python（`课设说明.md` §2 写的是 FastAPI 0.104 + PyTorch）。需求方明确要求
"后端用 Java""全部都要是 Java"，因此：

- 后端从 FastAPI 重写为 **Spring Boot 3.2.5 + JDK 17**；
- 推理服务从 Python（FastAPI + mmseg）重写为 **同为 Spring Boot 的 Java 服务**（mock 实现）；
- 原 Python 实现没有删除，完整归档在分支 **`legacy/python-backend`**。

**需要提前说明的边界**：真模型（mmseg / PyTorch）无法在 JVM 内运行。要在"纯 Java"下接真模型，
需要把权重导出为 ONNX/TorchScript，用 Java 侧推理引擎加载；否则只能保留一个 Python 边车容器。
课设允许"推理降级为 mock 或预计算掩膜"，当前 mock 已满足契约（进度、坐标、类别、confidence 全部真实）。

---

## 2. 目录结构对照

| 原来（Python） | 现在（Java） |
|---|---|
| `backend/app/routers/*.py` | `backend/src/main/java/com/lailcs/web/*Controller.java` |
| `backend/app/services/*_service.py` | `backend/src/main/java/com/lailcs/service/*.java` |
| `backend/app/db/models.py` + `database.py` | `backend/src/main/java/com/lailcs/repo/*Repository.java`（JdbcTemplate，无 ORM） |
| `backend/app/schemas.py` | `backend/src/main/java/com/lailcs/dto/*Dtos.java`（record + Jackson SNAKE_CASE） |
| `backend/app/errors.py` + `main.py` 异常处理 | `common/ApiException.java` + `common/GlobalExceptionHandler.java` + `common/ErrorBody.java` |
| `backend/app/task_state.py` | `common/TaskState.java` |
| `backend/app/security.py` / `deps.py` | `security/{JwtService,AuthInterceptor,AuthPrincipal,AuthPrincipalResolver,CurrentUser}.java` |
| `backend/app/tasks/*`（Celery） | `service/InferenceWorker.java`（同一 jar 换 `worker` profile，从 Redis 队列取批次） |
| `backend/app/inference/server.py` | `inference/src/main/java/com/lailcs/inference/*`（独立 Maven 模块） |
| `backend/app/db/schema/01-tables.sql` 等 | `db/01-tables.sql`、`db/02-procedures.sql`、`db/smoke.sql`（语言无关，**唯一 DDL 源**） |
| alembic 迁移 | 不再需要：直接 `psql -f db/01-tables.sql db/02-procedures.sql`，种子账号由 `SeedConfig` 启动时幂等补 |

---

## 3. 构建与运行（本机已实测）

```powershell
# 环境：JDK 17+（本机 25 编译、release 17）、Maven 3.9+
cd backend;  mvn -DskipTests package     # 产出 target/lailcs-backend.jar（约 66 MB fat jar）
cd inference; mvn -DskipTests package    # 产出 target/lailcs-inference.jar

# 全栈（首次构建 ~10-15 分钟，Maven 依赖多；已配阿里云镜像）
$env:DB_PASSWORD='changeme'; $env:INTERNAL_TOKEN='dev-internal-token'
docker compose up -d --build
docker cp db/01-tables.sql lailcs-db-1:/tmp/01.sql
docker cp db/02-procedures.sql lailcs-db-1:/tmp/02.sql
docker exec lailcs-db-1 psql -U lailcs -d lailcs -f /tmp/01.sql
docker exec lailcs-db-1 psql -U lailcs -d lailcs -f /tmp/02.sql
```

**开发期热更新（不必重建镜像）**：

```powershell
cd backend; mvn -q -DskipTests package
docker cp target/lailcs-backend.jar lailcs-backend-1:/app/app.jar; docker restart lailcs-backend-1
docker cp target/lailcs-backend.jar lailcs-worker-1:/app/app.jar;  docker restart lailcs-worker-1
```

---

## 4. 已验证的证据（真跑，不是纸面）

| 项 | 结果 |
|---|---|
| 建库 | `db/01-tables.sql` + `db/02-procedures.sql` 灌入 postgis:15-3.3 无报错，7 表 + 4 函数齐全 |
| 健康检查 | `GET /api/v1/health` → `{"status":"ok","service":"backend","version":"1.0.0"}`；`/health/db` 返回 PG 15.4 + PostGIS 3.3 |
| 种子账号 | `admin/admin123`、`surveyor1/123456`、`reviewer1/123456` 可登录，`expires_in=86400` |
| 单元测试 | `mvn test -Dtest=TaskStateTest` 通过（状态机 4 组断言） |
| 端到端 | `scripts/e2e.ps1` → `E2E OK`：登录→建任务→上传(patches=4)→推理→进度 100%→AI 28 图斑 v1→画/改/删 v2–v4→统计 7 行→版本链 `delete,update,create,ai_infer`→提交+审核 done→导出 GeoJSON 28 要素 |

---

## 5. 转换过程中踩到的坑（都会再踩，记下来）

1. **Maven 镜像主机名**：`maven.aliyun.com/repository/public`（不是 `mirrors.aliyun.com/repository/public`，后者对 Maven 路径 404）。
2. **GeoTools 30 包名迁移**：`org.opengis.*` → `org.geotools.api.*`（`referencing.crs`、`feature.simple`）；`GeometryJSON` 在 `gt-geojson`，必须单独加依赖。
3. **`GeoTiffReader` 不是 AutoCloseable**：只能 `try/finally + dispose()`。
4. **compose 的 `command` 不会传给 `sh -c` 的 java**：镜像 ENTRYPOINT 是 `sh -c "exec java ... -jar app.jar"` 时，`command: ["--spring.profiles.active=worker"]` 会被当成 `$0/$1` 丢掉 → worker 退化成再起一个 Web 进程抢 8000。修法：ENTRYPOINT 末尾加 `"$@"`，或给 worker 单独覆写 `entrypoint`。
5. **Worker 调 Redis 阻塞读**：Lettuce 上 `rightPop(key, Duration)` 会因命令超时抛 `QueryTimeoutException`，队列永远读不到 → 改非阻塞 `rightPop` + `@Scheduled`。
6. **推理服务的 Jackson 命名**：worker 发的是 snake_case（`inference_id`/`image_path`），推理模块也必须配 `property-naming-strategy: SNAKE_CASE`，否则记录字段全 null → NPE。
7. **mock 几何必须合法**：8×8 网格若用浮点除法算边界，相邻格差 1e-9，union 后写 GeoJSON 被截断成同一顶点 → PostGIS 报 `Self-intersection`。修法：角点先量化到 6 位小数，并 `buffer(0)` 兜底。
8. **PostgreSQL `real` → JDBC `Float`**：`(Double) rs.getObject("confidence")` 会 `ClassCastException`，统一走 `Number.doubleValue()`。
9. **Windows PowerShell 5.1 读 `.ps1` 按 GBK**：含中文的脚本必须存成 **UTF-8 with BOM**，否则引号被吃掉、语法崩。
10. **`Set-Content -Encoding UTF8` 写 BOM**：javac 会报"非法字符 `\ufeff`"；改源码请用编辑器/`[System.IO.File]::WriteAllText(..., UTF8Encoding($false))`。

---

## 6. 还没做的（诚实清单）

| 缺口 | 说明 | 建议归属 |
|---|---|---|
| JUnit 覆盖 | 目前只有 `TaskStateTest` + `MakeTifTest`；缺 service 层与 Testcontainers 集成测试 | B1/B2 各自补自己模块 |
| 真模型推理 | Java 侧只有 mock；mmseg 权重需转 ONNX/TorchScript 才能纯 Java 加载 | B2 + 训练同学 |
| 前端 | 10 个页面仍是壳；接口与类型已就绪，SSE/WebSocket 进度未联调 | 前端同学 |
| 文档 01–10 | Pressman 过程文档仍是 TODO 壳 | 文档同学 |
| `docs/team/*` 旧任务书 | 模块划分仍有效，但文件路径是 Python 时代的，按本文第 2 节替换 | 谁接手谁改 |
| 训练 | LoveDA 配置就绪，权重未训（课设允许降级） | 训练同学 |

---

## 7. 给接手人的三条硬约束

1. **契约是唯一规格源**：`docs/00-api-contract.md`。错误体是扁平的 `{code,message,details}`；`Progress.status` 是推理状态；对外的多边形 ID 是 `feature_id`。
2. **写库只走 `sp_commit_version`，面积只走 `fn_area_m2`（椭球面积），状态迁移只走 `TaskState`**，controller 里不许出现 SQL。
3. **改完 `service/` 或 worker 必须重启 worker 容器**，没有热重载。
