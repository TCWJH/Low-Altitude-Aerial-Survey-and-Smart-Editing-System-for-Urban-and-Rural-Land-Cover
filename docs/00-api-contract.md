# LAI-LCS 前后端接口契约 v1.0

> **本文件是前后端唯一的权威约定。** 前端按它写 mock 和类型，后端按它实现接口，联调时以它为准。
> 有冲突时以本文为准；要改本文（字段、路径、状态码），先在群里说明、组长同意后再改，并更新文末"变更记录"。
>
> - 适用范围：浏览器 ↔ backend 的全部 REST/WS 接口（§4），以及 backend ↔ inference 的内部接口（§5）
> - 标注 **[扩展]** 的接口不在《课设说明》§4 原定的 24 个之内，是为了让页面能跑通而补的，需组长确认
> - 优先级：**P0** = 演示闭环必需，第一批做；**P1** = 评分加分项；**P2** = 有时间再做

---

## 0. 一页看懂：前后端怎么并行

```
前端(C) ──按本文写 mock 数据──→ 页面全部可点
后端(A/D/E) ──按本文实现接口──→ /docs 里接口可调
                     │
     联调：前端 USE_MOCK=false，逐个模块切换，对不上就查本文
                     │
算法(B，后置)：只替换 inference 容器（§5），前后端代码零改动
```

**算法为什么可以后置**：推理服务被隔离在 §5 的内部接口后面。先用 `MODEL_VARIANT=mock`（随机生成 7 类多边形）把整条链路跑通，真模型做好后替换 inference 容器即可，前端和业务后端都不受影响。

---

## 1. 通用约定

### 1.1 基本信息

| 项 | 约定 |
|---|---|
| Base URL | `/api/v1`（前端开发时 Vite 代理到 `http://localhost:8000`） |
| 数据格式 | 请求和响应都是 `application/json; charset=utf-8`（上传、下载接口除外） |
| 字段命名 | **snake_case**（前端 TS 类型也用 snake_case，不做转换） |
| ID | UUID 字符串，例如 `"3f2b...-..."`；`versions` 只用整数版本号 `version` |
| 时间 | ISO 8601 带时区，例如 `"2026-12-06T14:30:00+08:00"`；只有日期的字段用 `"2026-12-31"` |
| 坐标 | 接口里的几何一律是 **GeoJSON + EPSG:4326**，坐标顺序为 `[经度, 纬度]` |
| bbox | 数组 `[min_lng, min_lat, max_lng, max_lat]`；用作 query 参数时写成逗号分隔：`bbox=120.1,30.2,120.3,30.4` |
| 面积 | 同时返回 `area_m2`（平方米，保留 2 位）和 `area_mu`（亩，保留 4 位）；**1 亩 = 666.6667 m²**；面积一律由后端在 EPSG:4526 下计算，前端不自己算 |
| 空值 | 字段始终返回；没有值就返回 `null`，不要省略字段 |

### 1.2 认证

- 除 `POST /auth/login` 和 `POST /auth/register` 外，所有接口都要带请求头 `Authorization: Bearer <access_token>`
- access_token 有效期 24h，refresh_token 7d
- token 缺失、无效或过期返回 **401**；登录了但角色不够返回 **403**
- 前端处理：遇到 401 先调用一次 `/auth/refresh`，失败就跳到 `/login`；遇到 403 提示"无权限"
- WebSocket 无法带请求头，token 放在 query 参数里：`?token=<access_token>`

### 1.3 分页

请求参数：`page`（从 1 开始，默认 1），`page_size`（默认 20，最大 100）

```json
{ "items": [ ... ], "total": 57, "page": 1, "page_size": 20 }
```

### 1.4 错误格式（所有非 2xx 响应统一用这个格式）

```json
{
  "code": "TASK_NAME_DUPLICATED",
  "message": "任务名已存在",
  "details": null
}
```

- `code` 给程序判断用，`message` 是中文，前端可以直接弹出显示
- FastAPI 自带的 422 校验错误也要转成这个格式（在全局 exception handler 里统一处理）。`details` 放字段级错误：`[{ "field": "name", "message": "不能为空" }]`

### 1.5 错误码表

| HTTP | code | 场景 |
|:-:|---|---|
| 400 | `IMAGE_FORMAT_INVALID` | 不是 .tif/.tiff，或文件无法用 GeoTIFF 方式读取 |
| 400 | `IMAGE_NO_CRS` | GeoTIFF 不带坐标系 |
| 400 | `IMAGE_LIMIT_EXCEEDED` | 单任务影像超过 50 张 |
| 401 | `AUTH_INVALID_CREDENTIALS` | 用户名或密码错误 |
| 401 | `AUTH_TOKEN_INVALID` | token 缺失、无效或过期 |
| 403 | `FORBIDDEN` | 角色不够，或者不是该任务的负责人 |
| 404 | `NOT_FOUND` | 资源不存在（为避免泄露，没有权限看的资源也返回 404） |
| 409 | `TASK_NAME_DUPLICATED` | 任务名重复 |
| 409 | `TASK_STATE_INVALID` | 当前任务状态不允许这个操作（见 §2.2） |
| 409 | `VERSION_CONFLICT` | 编辑时 `base_version` 不等于任务当前版本（别人先改了） |
| 409 | `USERNAME_TAKEN` | 注册时用户名已存在 |
| 413 | `IMAGE_TOO_LARGE` | 单文件超过 200 MB |
| 422 | `VALIDATION_ERROR` | 参数校验失败 |
| 422 | `GEOMETRY_INVALID` | 几何非法（自相交、不闭合、面积为 0、类型不对） |
| 503 | `INFERENCE_UNAVAILABLE` | 推理服务连不上 |
| 500 | `INTERNAL_ERROR` | 其他未处理异常（message 里不要带堆栈） |

---

## 2. 公共字典（前后端共用常量，必须完全一致）

### 2.1 角色 `role`

| 值 | 中文 | 能做什么 |
|---|---|---|
| `surveyor` | 调查员 | 建任务、传影像、启动推理、编辑**自己任务**的多边形、提交审核 |
| `reviewer` | 审核员 | 查看所有任务、编辑多边形、审核通过或驳回 |
| `admin` | 管理员 | 拥有以上全部权限，另外可以管理用户 |

注册的新用户默认是 `surveyor`，角色由 admin 修改。种子账号：`admin / admin123`。

### 2.2 任务状态 `task.status` 与状态机

| 值 | 中文（前端显示） | 含义 |
|---|---|---|
| `pending` | 待上传 | 刚创建，还没有影像 |
| `uploading` | 待分析 | 已有影像，可以继续上传或启动分析 |
| `inferring` | 分析中 | AI 推理进行中 |
| `reviewing` | 待审核 | 推理完成；在这个状态下调查员修正、审核员审核 |
| `done` | 已完成 | 审核通过 |
| `failed` | 分析失败 | 推理失败，可以重新启动 |

```
pending ──上传第1张影像──→ uploading ──POST /infer──→ inferring ──成功──→ reviewing ──审核通过──→ done
                              ▲                          │  │                  ▲    │
                              └────POST /cancel──────────┘  └─失败→ failed ─────┘    │ 审核驳回: 仍为 reviewing
                                                                (POST /infer 重试)     │ (记录驳回意见)
                              uploading ←─删光影像（只剩 0 张时回 pending）           done ──重新打开──→ reviewing [P2]
```

**各状态允许的操作**（不允许的一律返回 409 `TASK_STATE_INVALID`）：

| 操作 | pending | uploading | inferring | reviewing | done | failed |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| 改任务信息（PATCH） | ✓ | ✓ | ✓ | ✓ | ✗ | ✓ |
| 删任务 | ✓ | ✓ | ✗ | ✓ | ✓ | ✓ |
| 上传 / 删影像 | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ |
| 启动推理 | ✗ | ✓ | ✗ | ✗ | ✗ | ✓ |
| 取消推理 | ✗ | ✗ | ✓ | ✗ | ✗ | ✗ |
| 增删改多边形 | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ |
| 提交审核 / 审核 | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ |
| 查看多边形 / 统计 / 导出 | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ |

> 关于重新推理：`failed` 状态下可以重新推理；`reviewing` 状态下不允许，以免覆盖人工修正。

### 2.3 地表类别 `class_id`（**全组背下来**）

| class_id | key | 中文 | 颜色（前端 colorMap） |
|:-:|---|---|---|
| 0 | `ignore` | 忽略 | 不显示，不落库，不导出 |
| 1 | `background` | 背景 | `#D9D9D9` 浅灰 |
| 2 | `building` | 建筑 | `#E53935` 红 |
| 3 | `road` | 道路 | `#757575` 灰 |
| 4 | `water` | 水体 | `#1E88E5` 蓝 |
| 5 | `barren` | 裸地 | `#9E9D24` 橄榄 |
| 6 | `vegetation` | 植被 | `#43A047` 绿 |
| 7 | `agriculture` | 农田 | `#FDD835` 黄 |
| 8 | `vehicle` | 车辆 | `#D81B60` 品红（预留，课设不会产出） |

- 接口里的 `class_id` 只会出现 1..7，传入 0 或 8 返回 422 `VALIDATION_ERROR`
- 类别名和颜色**不存数据库**，前端和后端（导出用）各维护一份同样的常量表
- 模型原始输出是 0..6，**+1 只在 inference 服务内部做**（§5），出了 inference 容器就全是 1..7

### 2.4 其他枚举

| 字段 | 取值 |
|---|---|
| `polygon.source` | `ai`（AI 生成）/ `manual`（人工新增或修改过） |
| `inference.status` | `queued` / `running` / `succeeded` / `failed` / `cancelled` |
| `version.change_type` | `ai_infer` / `create` / `update` / `delete` / `restore` / `submit` / `approve` / `reject` |
| `report.status` | `pending` / `ready` / `failed` |
| 导出 `format` | `geojson` / `shapefile` / `kml` |
| 导出 `crs` | `EPSG:4326`（默认）/ `EPSG:4526` |

---

## 3. 数据结构（TypeScript 表示，前端直接复制到 `src/types/api.ts`）

```ts
type UUID = string;
type ISODateTime = string;   // "2026-12-06T14:30:00+08:00"
type BBox = [number, number, number, number];
type Role = 'surveyor' | 'reviewer' | 'admin';
type TaskStatus = 'pending' | 'uploading' | 'inferring' | 'reviewing' | 'done' | 'failed';
type ClassId = 1 | 2 | 3 | 4 | 5 | 6 | 7;

interface UserBrief { id: UUID; username: string; }

interface User extends UserBrief {
  role: Role;
  display_name: string | null;
  is_active: boolean;
  created_at: ISODateTime;
}

interface Task {
  id: UUID;
  name: string;                 // 1–50 字符，全局唯一
  description: string | null;   // ≤500 字符
  assignee: string | null;      // 责任人（自由文本）
  deadline: string | null;      // "2026-12-31"
  status: TaskStatus;
  owner: UserBrief;
  current_version: number;      // 0 = 还没有多边形；推理成功后 ≥1
  image_count: number;
  bbox: BBox | null;            // 所有影像范围的并集；没有影像时为 null
  last_review: ReviewRecord | null;
  created_at: ISODateTime;
  updated_at: ISODateTime;
}

interface ReviewRecord {
  action: 'submit' | 'approve' | 'reject';
  comment: string | null;
  by: UserBrief;
  at: ISODateTime;
}

interface Image {
  id: UUID;
  task_id: UUID;
  filename: string;
  size_bytes: number;
  width: number;                // 像素
  height: number;
  crs: string;                  // 原始坐标系，如 "EPSG:32650"
  resolution_m: number;         // 地面分辨率，米/像素
  bbox: BBox;                   // EPSG:4326
  patches_count: number;        // 按 1024 切片算出的数量
  captured_at: ISODateTime | null;
  preview_url: string;          // "/api/v1/images/{id}/preview"
  created_at: ISODateTime;
}

interface Progress {
  task_id: UUID;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | null;  // null = 从未推理
  percent: number;              // 0–100 整数
  patches_total: number;
  patches_done: number;
  current_image_id: UUID | null;
  current_patch: number | null;
  eta_seconds: number | null;
  error: string | null;
  started_at: ISODateTime | null;
  finished_at: ISODateTime | null;
  images: Array<{ image_id: UUID; inference_id: UUID; status: Exclude<Progress['status'], null>; patches_total: number; patches_done: number }>;
}

// 多边形用标准 GeoJSON Feature；properties 是约定字段
interface PolygonProperties {
  id: UUID;                     // 稳定 ID：同一地块跨版本不变（见 §4.5 说明）
  class_id: ClassId;
  confidence: number | null;    // AI 置信度 0–1；人工新增的为 null
  source: 'ai' | 'manual';
  area_m2: number;
  area_mu: number;
  version: number;              // 这条数据所属的任务版本
  updated_in_version: number;   // 最近一次被修改的版本（P7 差异高亮用）
  modified_by: UserBrief | null;   // AI 生成且没人改过的为 null
  modified_at: ISODateTime;
  reason: string | null;        // 最近一次修改原因
}
interface PolygonFeature {
  type: 'Feature';
  id: UUID;                     // 与 properties.id 相同
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  properties: PolygonProperties;
}
interface PolygonCollection {
  type: 'FeatureCollection';
  task_id: UUID;
  version: number;
  features: PolygonFeature[];
}

interface Version {
  version: number;              // submit/approve/reject 这三类审核记录不产生新版本，这里填审核时的任务版本（会与数据版本同号）
  change_type: 'ai_infer' | 'create' | 'update' | 'delete' | 'restore' | 'submit' | 'approve' | 'reject';
  change_log: string | null;    // 修改原因 / 审核意见
  changed_by: UserBrief | null; // ai_infer 为 null
  changed_at: ISODateTime;
  polygon_count: number;        // 该版本的多边形数
  affected_ids: UUID[];         // 本次改动涉及的多边形 id（ai_infer 时为 []）
}

interface StatsItem { class_id: ClassId; area_m2: number; area_mu: number; polygon_count: number; ratio: number; /* 0–1 */ }
interface Stats {
  task_id: UUID;
  version: number;
  scope: 'task' | 'bbox' | 'ids';
  total_area_m2: number;
  total_area_mu: number;
  items: StatsItem[];           // 固定 7 项，class_id 1..7 升序，没有的类面积为 0
}

interface Report {
  id: UUID;
  task_id: UUID;
  version: number;
  status: 'pending' | 'ready' | 'failed';
  download_url: string | null;  // ready 时有值
  error: string | null;
  created_at: ISODateTime;
}
```

---

## 4. 接口详述

总览（★ = 原定 24 个之内；[扩展] = 补充）：

| # | 方法 | 路径 | 优先级 | 后端负责 |
|:-:|---|---|:-:|:-:|
| 1★ | POST | `/auth/login` | P0 | A |
| 2★ | POST | `/auth/register` | P1 | A |
| 3★ | GET | `/auth/me` | P0 | A |
| 4 | POST | `/auth/refresh` [扩展] | P2 | A |
| 5★ | POST | `/tasks` | P0 | A |
| 6★ | GET | `/tasks` | P0 | A |
| 7★ | GET | `/tasks/{id}` | P0 | A |
| 8★ | PATCH | `/tasks/{id}` | P1 | A |
| 9★ | DELETE | `/tasks/{id}` | P1 | A |
| 10 | POST | `/tasks/{id}/submit` [扩展] | P0 | A |
| 11 | POST | `/tasks/{id}/review` [扩展] | P0 | A |
| 12★ | POST | `/tasks/{id}/images` | P0 | A |
| 13★ | GET | `/tasks/{id}/images` | P0 | A |
| 14★ | DELETE | `/images/{id}` | P1 | A |
| 15 | GET | `/images/{id}/preview` [扩展] | P0 | A |
| 16★ | POST | `/tasks/{id}/infer` | P0 | A |
| 17★ | GET | `/tasks/{id}/progress` | P0 | A |
| 18 | WS | `/api/v1/ws/tasks/{id}/progress` [扩展] | P1 | A |
| 19★ | POST | `/tasks/{id}/cancel` | P1 | A |
| 20★ | GET | `/tasks/{id}/polygons` | P0 | D |
| 21★ | POST | `/tasks/{id}/polygons` | P0 | D |
| 22★ | PATCH | `/polygons/{id}` | P0 | D |
| 23★ | DELETE | `/polygons/{id}` | P0 | D |
| 24★ | GET | `/tasks/{id}/versions` | P1 | D |
| 25★ | GET | `/tasks/{id}/versions/{v}` | P1 | D |
| 26 | POST | `/tasks/{id}/versions/{v}/restore` [扩展] | P1 | D |
| 27★ | GET | `/tasks/{id}/stats` | P0 | D |
| 28★ | GET | `/tasks/{id}/export` | P0（geojson）/ P1（其余） | E |
| 29★ | POST | `/tasks/{id}/report` | P2 | E |
| 30★ | GET | `/tasks/{id}/report/{rid}` | P2 | E |
| 31 | GET | `/users` [扩展] | P2 | A |
| 32 | PATCH | `/users/{id}` [扩展] | P2 | A |

> 后端负责人按 README 分工推定：A = 认证/任务/影像/推理编排，D = 多边形/版本/统计（空间 SQL），E = 导出/报告。如有调整，以组长分配为准。

---

### 4.1 认证

#### 1. `POST /auth/login` — 登录（P0）

请求：
```json
{ "username": "admin", "password": "admin123" }
```
响应 200：
```json
{
  "access_token": "eyJ...",
  "refresh_token": "eyJ...",
  "token_type": "bearer",
  "expires_in": 86400,
  "user": { "id": "…", "username": "admin", "role": "admin", "display_name": "管理员", "is_active": true, "created_at": "…" }
}
```
错误：401 `AUTH_INVALID_CREDENTIALS`；账号被禁用（`is_active=false`）也返回 401，message 为"账号已停用"。

#### 2. `POST /auth/register` — 注册（P1）

请求：`{ "username": "wang", "password": "******", "display_name": "小王" }`
- username：3–32 位，允许字母、数字、下划线；password：至少 6 位
- 响应 201：`User`（role 固定为 `surveyor`）
- 错误：409 `USERNAME_TAKEN`，422

#### 3. `GET /auth/me` — 当前用户（P0）

响应 200：`User`。前端刷新页面后用它恢复登录态。

#### 4. `POST /auth/refresh` [扩展]（P2）

请求：`{ "refresh_token": "…" }`，响应 200 的格式与 login 相同（会返回新的 refresh_token）。
P2 之前可以不做，前端遇到 401 直接跳登录页。

---

### 4.2 任务

权限：surveyor 只能看和操作自己 `owner` 的任务；reviewer 和 admin 可以看全部任务。

#### 5. `POST /tasks` — 新建任务（F1，P0）

请求：
```json
{ "name": "XX区2026年调查", "description": "…", "assignee": "王工", "deadline": "2026-12-31" }
```
- name：必填，去掉首尾空格后 1–50 字符，全局唯一（已删除的任务不算）
- description：≤500 字符。**超长时返回 422，不做截断**；前端输入框加 maxLength=500
- 响应 **201**：`Task`（`status="pending"`，`current_version=0`）
- 错误：409 `TASK_NAME_DUPLICATED`，422（name 为空时 message 为"任务名称不能为空"）

#### 6. `GET /tasks` — 任务列表（P0）

Query：`page`、`page_size`、`status`（可多选，逗号分隔）、`keyword`（按名称模糊搜索）、`mine=true`（只看自己的）、`sort`（`created_at_desc` 默认 / `deadline_asc`）、`assigned=true`（[扩展] 只看分配给我的，见 §4.9）

响应 200：分页对象，`items: Task[]`

#### 7. `GET /tasks/{id}` — 任务详情（P0）

响应 200：`Task`。错误：404。

#### 8. `PATCH /tasks/{id}` — 修改任务（P1）

请求：只传要改的字段，可改的有 `name`、`description`、`assignee`、`deadline`。
**不能通过 PATCH 改 `status`**，状态只能由动作接口驱动（上传、推理、提交、审核）。
响应 200：`Task`。错误：403、404、409（重名或状态不允许）、422。

#### 9. `DELETE /tasks/{id}` — 删除任务（P1）

**软删除**：任务进入回收站（`deleted_at` 置位、任务名让出唯一约束），30 天内可用
`POST /tasks/{id}/restore` 恢复，到期由 `TrashSweeper` 物理清理影像与图斑。
`done` 状态不允许删除，只能用 `POST /tasks/{id}/archive` 归档；`inferring` 状态下删除返回 409。
只有 owner 或 admin 可以删。
响应 **204** 无 body。相关端点：`GET /tasks/trash`、`POST /tasks/{id}/restore|archive|unarchive`。

#### 10. `POST /tasks/{id}/submit` — 提交审核 [扩展]（P0）

调查员修正完后点"提交审核"。前置状态为 `reviewing`；只有 owner 可以提交。
请求：`{ "comment": "已修正加油站等 12 处" }`（选填）
效果：写一条 `change_type=submit` 的版本审计记录（**版本号不变**），更新 `task.last_review`
响应 200：`Task`

#### 11. `POST /tasks/{id}/review` — 审核 [扩展]（P0）

只有 reviewer 和 admin 可以审核；前置状态为 `reviewing`。
请求：
```json
{ "action": "approve", "comment": "通过" }        // 或 "reject"，驳回时 comment 必填
```
- approve：状态变为 `done`，写一条 `change_type=approve` 的审计记录
- reject：状态仍为 `reviewing`，写一条 `change_type=reject` 的审计记录；前端在任务详情页显示驳回意见
- 响应 200：`Task`

> 不要求必须先 submit 才能 review（这样演示路径更短）。前端可以根据 `last_review.action === 'submit'` 给审核员显示"待审"标记。

---

### 4.3 影像

#### 12. `POST /tasks/{id}/images` — 上传影像（F2，P0）

- `Content-Type: multipart/form-data`，字段名为 **`files`**，可以放多个文件
- 前置状态：`pending` / `uploading` / `failed`；第 1 张上传成功后，`pending` 变为 `uploading`
- 校验：扩展名为 `.tif/.tiff`；单文件 ≤200 MB；能用 rasterio 打开；**必须有 CRS**；任务影像总数 ≤50
- **宽高不要求是 1024 的倍数**（推理时用反射填充补齐，见 §5）
- 后端读取元数据：宽高、CRS、分辨率、bbox（转换到 4326）、`patches_count = ceil(W/1024) × ceil(H/1024)`、拍摄时间（TIFF 的 DateTime 标签，没有就为 null）
- **按文件逐个处理，允许部分成功**，响应 **201**：
```json
{
  "uploaded": [ { /* Image */ } ],
  "failed":   [ { "filename": "a.jpg", "code": "IMAGE_FORMAT_INVALID", "message": "仅支持 GeoTIFF(.tif/.tiff)" } ]
}
```
- 全部失败时也返回 201，由 `failed` 列表说明原因；**只有整个请求都非法时**才返回 4xx（比如任务状态不对返回 409、超过 50 张返回 400）
- 上传进度条由前端用 axios 的 `onUploadProgress` 实现，后端不需要处理
- 上传失败要重试时，前端只需对失败的文件重新调用一次本接口

#### 13. `GET /tasks/{id}/images` — 影像列表（P0）

响应 200：`{ "items": Image[] }`（不分页，最多 50 条）

#### 14. `DELETE /images/{id}` — 删除影像（P1）

前置状态同上传。删到 0 张时任务状态变回 `pending`。响应 204。

#### 15. `GET /images/{id}/preview` — 预览底图 [扩展]（P0）

用于在地图上叠加显示原始影像。
- 响应 `image/png`（带透明通道，nodata 区域透明），**最长边不超过 2048px**
- 后端生成方式：用 rasterio 把影像**重投影到 EPSG:3857** 后缩放成 PNG。Leaflet 的 ImageOverlay 是在 3857 空间里线性拉伸的，只有这样才能和多边形严格对齐
- 前端用法：`L.imageOverlay(preview_url, [[bbox[1], bbox[0]], [bbox[3], bbox[2]]])`
- 鉴权：`<img>` 标签带不了请求头，所以本接口同时接受 `?token=` 参数；或者前端先用 axios 取到 blob 再转成 objectURL（推荐后者，更安全）
- 建议后端在上传时就生成好并缓存，不要每次请求再算

---

### 4.4 AI 推理

#### 16. `POST /tasks/{id}/infer` — 启动推理（F3，P0）

请求（各字段都可选）：
```json
{ "model": "convnext-b-upernet", "tta": false, "image_ids": null }
```
- `image_ids` 为 null 时表示对该任务的全部影像推理
- 前置状态：`uploading` 或 `failed`，否则返回 409；该任务没有影像时返回 409
- 后端**立即返回**，然后状态变为 `inferring`，每张影像建一条 inference 记录，并投递 Celery 任务
- 响应 **202**：
```json
{ "task_id": "…", "inference_ids": ["…", "…"], "patches_total": 42 }
```
（`patches_total` 是各影像 `patches_count` 之和；前端弹"已受理，共 42 个切片"）

**推理全部成功后后端自动执行**：多边形写入新版本（`change_type=ai_infer`）→ 状态变为 `reviewing`。
**有任何一张影像失败时**：状态变为 `failed`，在 `Progress.error` 里写原因。

#### 17. `GET /tasks/{id}/progress` — 查询进度（P0）

响应 200：`Progress`（§3）。
- 进度**必须从数据库读取**，不能只存在内存里，这样刷新页面、关掉浏览器再打开都不会丢
- `percent = floor(patches_done / patches_total × 100)`；所有多边形写库完成后才算 100
- 从来没推理过的任务返回 200，其中 `status=null`、`percent=0`
- **前端 P0 用轮询**：`inferring` 状态下每 2 秒请求一次，`status` 变成 `succeeded`/`failed`/`cancelled` 后停止轮询，然后重新拉取任务详情和多边形

#### 18. `WS /api/v1/ws/tasks/{id}/progress?token=…` [扩展]（P1）

连上后服务端每次进度变化都推送一条消息，内容是完整的 `Progress` JSON；推理结束推最后一条后由服务端关闭连接。前端先做轮询，WS 只是锦上添花，断线后自动退回轮询。

#### 19. `POST /tasks/{id}/cancel` — 取消推理（P1）

前置状态为 `inferring`。效果：未完成的 inference 记录标记为 `cancelled`，任务状态回到 `uploading`，已推理的部分结果**丢弃不写库**。响应 200：`Task`。

---

### 4.5 多边形与版本（核心）

#### 版本模型说明（后端 D 必读，前端也要懂）

1. **任何一次写操作**（新增、修改、删除一个多边形，恢复某个版本）都让 `task.current_version + 1`，并写一条 `versions` 审计记录
2. 每个版本都能查到**完整快照**：`GET /tasks/{id}/polygons?version=3` 返回第 3 版时所有未删除的多边形。具体怎么存（完整快照还是增量 + 视图）由 D 决定，但接口行为必须是快照语义
3. **多边形 `id` 跨版本稳定**：同一个地块被修改后 id 不变。这样前端撤销栈、版本对比才能按 id 对应。如果 D 的表设计是每个版本一行，需要增加一个稳定的 `feature_id` 列，对外暴露为 `id`
4. **乐观锁**：所有写操作都要带 `base_version`（前端认为的当前版本）。它不等于 `task.current_version` 时返回 409 `VERSION_CONFLICT`，前端提示"数据已被他人修改，请刷新"
5. 写操作统一走存储过程 `sp_commit_version`，保证"版本号 +1、写审计、写多边形、更新指针"这几步在一个事务里完成
6. **撤销/重做由前端实现**：撤销就是发一个反向操作（比如撤销"删除"就是用原几何重新 POST，撤销"修改"就是用旧值再 PATCH），每次撤销也会产生一个新版本。后端不需要实现 undo 接口

#### 重叠处理（P1）

用户新画或修改的多边形如果压在别的多边形上，后端在同一事务里**从其他多边形中扣掉重叠部分**（`ST_Difference`）；扣完为空的就删除，结果为 MultiPolygon 的保留 MultiPolygon。被扣的多边形也计入 `affected_ids`。
不做重叠处理的话统计会重复计算面积，所以这一项 P1 必须做；P0 阶段可以先跳过。

#### 20. `GET /tasks/{id}/polygons` — 获取多边形（F4，P0）

Query：
- `version`：默认为当前版本
- `bbox`：只返回与视口相交的多边形（视口裁剪；数量超过 5000 时前端会带上这个参数）
- `class_ids`：例如 `2,3`，只返回这些类别

响应 200：`PolygonCollection`。前置状态：`reviewing` 或 `done`。

#### 21. `POST /tasks/{id}/polygons` — 新增多边形（F6 画笔，P0）

请求：
```json
{
  "base_version": 3,
  "class_id": 2,
  "geometry": { "type": "Polygon", "coordinates": [[[120.1,30.2],[120.2,30.2],[120.2,30.3],[120.1,30.2]]] },
  "reason": "补画漏识别的加油站"
}
```
- geometry 必须是 Polygon 或 MultiPolygon，坐标系为 4326；后端用 `ST_IsValid` 校验，非法返回 422 `GEOMETRY_INVALID`（前端可以先用 turf 的 `kinks` 做预检查）
- `reason` 选填，最长 200 字符
- 新多边形的 `source=manual`、`confidence=null`
- 权限：任务 owner、reviewer、admin
- 响应 **201**：
```json
{ "version": 4, "feature": { /* PolygonFeature */ }, "affected_ids": ["…"] }
```

#### 22. `PATCH /polygons/{id}` — 修改多边形（改类别、改顶点、拖动，P0）

请求（`class_id` 和 `geometry` 至少传一个）：
```json
{ "base_version": 4, "class_id": 2, "geometry": { … }, "reason": "AI 误判为裸地" }
```
- 修改后 `source` 变为 `manual`，`confidence` **保留原值**（属性卡上仍显示 AI 当时的置信度）
- 响应 200：`{ "version": 5, "feature": PolygonFeature, "affected_ids": [...] }`

#### 23. `DELETE /polygons/{id}?base_version=5&reason=xxx` — 删除多边形（橡皮，P0）

- 参数放在 query 里（不少客户端和代理会丢弃 DELETE 请求的 body）
- 响应 200：`{ "version": 6, "deleted_id": "…" }`（这里不用 204，因为前端需要拿到新版本号）

#### 24. `GET /tasks/{id}/versions` — 版本列表（P1）

响应 200：`{ "items": Version[] }`，按版本号倒序，不分页。

#### 25. `GET /tasks/{id}/versions/{v}` — 指定版本的多边形（P1）

与 `GET /tasks/{id}/polygons?version=v` 完全等价，返回 `PolygonCollection`。
P7 版本对比页：前端拉取两个版本，按 `id` 比较，`updated_in_version` 落在两个版本之间的标为"已修改"，只出现在一边的标为"新增"或"删除"。

#### 26. `POST /tasks/{id}/versions/{v}/restore` — 回退到某个版本 [扩展]（P1）

请求：`{ "base_version": 9, "reason": "回退误操作" }`
效果：把第 v 版的快照复制成**新的版本**（比如 v10，内容与 v3 相同），`change_type=restore`。历史不删除。
响应 200：`{ "version": 10 }`

---

### 4.6 面积统计

#### 27. `GET /tasks/{id}/stats` — 分类面积统计（F7，P0）

Query：
- `version`：默认为当前版本
- 统计范围三选一：不传表示整个任务；`bbox=…` 表示当前视野（与视口**相交裁剪后**的面积）；`ids=a,b,c` 表示选中的多边形

响应 200：`Stats`。示例：
```json
{
  "task_id": "…", "version": 6, "scope": "task",
  "total_area_m2": 152340.55, "total_area_mu": 228.5108,
  "items": [
    { "class_id": 1, "area_m2": 1200.00, "area_mu": 1.8000, "polygon_count": 3,  "ratio": 0.0079 },
    { "class_id": 2, "area_m2": 34200.10,"area_mu": 51.3002,"polygon_count": 87, "ratio": 0.2245 }
    // … 共 7 项
  ]
}
```
- 必须调用存储过程 `sp_recalc_task_stats`。悬停属性卡、统计页、PDF 报告的面积都走这**一条**计算路径，保证数值一致
- 每次编辑后，前端在拿到新版本号时重新拉取 stats（这样就满足"修改后 2 秒内重算"的要求）
- CSV 导出和 PNG 图表导出**由前端完成**（ECharts 的 `getDataURL` 加前端生成 CSV），后端不需要额外接口

---

### 4.7 导出与报告

#### 28. `GET /tasks/{id}/export` — 导出（F8）

Query：

| 参数 | 取值 | 默认 |
|---|---|---|
| `format` | `geojson`（P0）/ `shapefile`（P1）/ `kml`（P1） | `geojson` |
| `crs` | `EPSG:4326` / `EPSG:4526` | `EPSG:4326` |
| `version` | 整数 | 当前版本 |
| `bbox` / `ids` | 同 stats | 整个任务 |

- 响应为文件流。文件名是 `<任务名>_v<版本>.<ext>`，因为含中文，必须按 RFC 5987 写：
  `Content-Disposition: attachment; filename="export.<ext>"; filename*=UTF-8''<URL 编码后的文件名>`，前端优先解析 `filename*`
  - geojson：`application/geo+json`，扩展名 `.geojson`；结果超过 100 MB 时自动打包成 `.zip`
  - shapefile：`application/zip`，包内包含 `.shp/.shx/.dbf/.prj/.cpg`（`.cpg` 写 UTF-8，否则 QGIS 里中文乱码）
  - kml：`application/vnd.google-earth.kml+xml`；**KML 只支持 4326**，传 `crs=EPSG:4526` 时返回 422
- 属性字段（Shapefile 字段名不能超过 10 个字符，所以三种格式统一用下面的短名）：

| 字段 | 说明 |
|---|---|
| `poly_id` | 多边形 id |
| `cls_id` | class_id 1..7 |
| `cls_name` | 中文类名 |
| `conf` | 置信度，可为空 |
| `source` | ai / manual |
| `area_m2` | 平方米 |
| `area_mu` | 亩 |
| `version` | 版本号 |
| `mod_by` | 修改人用户名 |
| `mod_at` | 修改时间 ISO 字符串 |

- 前端下载方式：用 axios 设 `responseType: 'blob'` 取回文件，再从 `Content-Disposition` 解析出文件名并触发下载

#### 29. `POST /tasks/{id}/report` — 生成 PDF 报告（P2）

请求：`{ "version": null, "map_snapshot": "data:image/png;base64,…" }`
- `map_snapshot` 选填，是前端截取的当前地图图片（用 leaflet-image 或 html2canvas），后端直接嵌进 PDF，这样后端就不用自己渲染地图
- 响应 **202**：`Report`（`status="pending"`）
- 报告内容：任务信息、影像列表、分类面积表（同 stats）、饼图、版本与审核记录

#### 30. `GET /tasks/{id}/report/{rid}` — 获取报告（P2）

- 默认返回 JSON：`Report`。前端每 2 秒轮询一次，直到 `status=ready`
- 带上 `?download=1` 并且已就绪时，直接返回 `application/pdf` 文件流

---

### 4.8 用户管理（P9 系统设置页）[扩展]（P2）

#### 31. `GET /users` — 用户列表（仅 admin）

Query：`page`、`page_size`、`keyword`、`role`。响应：分页对象，`items: User[]`

#### 32. `PATCH /users/{id}` — 修改角色或停用（仅 admin）

请求：`{ "role": "reviewer", "is_active": true }`；响应 200：`User`。admin 不能停用自己，否则返回 422。

> P9 页面上的"模型上传、日志查看"**本轮不做**，页面上显示"即将上线"即可。

### 4.9 站内通知与任务分配 [扩展]

任务分配与审核结论通过站内通知送达用户：建任务/改任务时填写 `assignee` 后，
被分配人实时收到通知；审核通过/驳回时任务创建者收到通知。

- `assignee` 必须是**系统内活跃用户的 username**（不再是任意文本）。新建/修改时不是系统用户返回 422
  `VALIDATION_ERROR`，字段错误 `assignee`；空白视为"不分配"。
- `GET /users/pickable` — 活跃用户列表（所有已登录角色可用，供任务表单下拉），响应 `UserBrief[]`
- `GET /tasks?assigned=true` — 只看分配给我的任务（按当前登录用户 username 匹配）

#### 33. `GET /notifications` — 我的收件箱

响应 200：`Notification[]`（按时间倒序，最多 50 条）。

```ts
interface Notification {
  id: string;           // UUID
  task_id: string | null;
  type: 'assign' | 'approve' | 'reject';
  message: string;      // 中文，前端直接展示
  read: boolean;
  created_at: string;   // ISO 8601
}
```

#### 34. `POST /notifications/{id}/read` — 标记单条已读

只能操作自己的通知。响应 200 无 body。

#### 35. `POST /notifications/read-all` — 全部已读

响应 200 无 body。

#### 36. `WS /api/v1/ws/notifications?token=…` — 通知实时通道

长连接，服务端每秒查库、变了才推：`{ "unread": number, "items": Notification[] }`（items 为最近 5 条未读）。
前端断开/异常时退回 30s HTTP 轮询 `GET /notifications`。

### 4.10 图斑级审核问题 [扩展]

审核员在地图上点图斑（或空白处）提问题，调查员定位整改后送复核，审核员确认解决或退回。
状态机：`open`(待整改) → `fixed`(待复核) → `resolved`(已解决)；`fixed` 可退回 `open`；`open/fixed` 可 `cancelled`。
**阻断问题（blocking，默认 true）未清零时，`POST /tasks/{id}/review` 的 approve 返回 422**，message 提示未解决问题数。

```ts
interface ReviewIssue {
  id: string;
  task_id: string;
  feature_id: string | null;   // 锚定图斑（可为空）
  point: [number, number];     // 定位点
  version: number;             // 提出问题时任务版本
  category: 'wrong_class' | 'boundary' | 'missing' | 'extra' | 'other';
  comment: string;
  status: 'open' | 'fixed' | 'resolved' | 'cancelled';
  blocking: boolean;
  fix_note: string | null;     // 调查员处理说明
  fixed_version: number | null;
  raised_by: UserBrief; raised_at: string;
  fixed_by: UserBrief | null; fixed_at: string | null;
  resolved_by: UserBrief | null; resolved_at: string | null;
}
```

#### 37. `GET /tasks/{taskId}/issues` — 问题列表

Query：`status`（可选，按状态过滤）。响应 200：`ReviewIssue[]`（未解决在前，按提出时间倒序）。

#### 38. `POST /tasks/{taskId}/issues` — 提出问题（reviewer / admin，任务须 reviewing）

请求：`{ "feature_id": "…", "point": [120.1, 30.2], "category": "wrong_class", "comment": "…", "blocking": true }`
（feature_id 可选，point 必填）。响应 201：`ReviewIssue`。

#### 39. `POST /issues/{issueId}/fix` — 调查员整改完成（owner / reviewer / admin）

请求：`{ "note": "已改为农田" }`。`open → fixed`，记录处理说明与当前版本。响应 200：`ReviewIssue`。

#### 40. `POST /issues/{issueId}/resolve` — 审核员复核（reviewer / admin）

请求：`{ "action": "confirm" | "return" }`。confirm：`fixed → resolved`；return：`fixed → open`。响应 200：`ReviewIssue`。

#### 41. `POST /issues/{issueId}/cancel` — 审核员取消问题（reviewer / admin）

`open/fixed → cancelled`。响应 200：`ReviewIssue`。

---

## 5. 内部接口：backend ↔ inference（算法接入点）

> 浏览器访问不到这部分，Nginx **不转发** `/internal/*`。
> 算法后置的关键就在这里：**只要 inference 服务遵守本节约定，mock 换成真模型时其他代码不用动。**

### 5.1 inference 服务（端口 8001）

#### `GET /infer/health`
```json
{ "status": "ok", "model_variant": "mock", "device": "cpu", "model_loaded": true }
```

#### `POST /infer`（由 worker 调用）

请求：
```json
{
  "inference_id": "…",
  "image_path": "/data/uploads/<task_id>/<image_id>.tif",
  "model": "convnext-b-upernet",
  "tta": false,
  "callback_url": "http://backend:8000/internal/infer/<inference_id>/done"
}
```
- 影像通过共享 volume 传递，**不走 HTTP 传文件**
- 立即响应 202：`{ "inference_id": "…", "patches_total": 42 }`，然后在后台推理

#### 进度上报：Redis 发布订阅

- 频道：`infer:progress:<inference_id>`
- 每完成一个 patch 发布一条：`{ "patches_done": 7, "patches_total": 42, "current_patch": 7 }`
- worker 订阅这个频道，把进度写入 `inferences.percent` 表（前端查到的进度就来自这张表）

#### 完成回调：`POST http://backend:8000/internal/infer/{inference_id}/done`

- 请求头：`X-Internal-Token: <.env 里的 INTERNAL_TOKEN>`，backend 收到后校验，不对就返回 403
- 请求体：
```json
{
  "status": "succeeded",
  "error": null,
  "elapsed_ms": 83211,
  "features": {
    "type": "FeatureCollection",
    "features": [
      { "type": "Feature",
        "geometry": { "type": "Polygon", "coordinates": [ … ] },
        "properties": { "class_id": 2, "confidence": 0.93 } }
    ]
  }
}
```
- **inference 服务对 `features` 的保证**：坐标系是 EPSG:4326；`class_id` 只有 1..7（已经做过 +1，ignore 类不输出）；几何合法（经过 `make_valid`）；已经去掉面积 < 4 个像素的碎斑；`confidence` 是该多边形内像素 softmax 最大值的平均
- 失败时：`{ "status": "failed", "error": "CUDA OOM at patch 17", "features": null }`
- backend 收到后：调用 `sp_commit_version` 批量写库（`source=ai`，`change_type=ai_infer`）。**同一任务有多张影像时，等全部影像回调完成后合并成一个版本**；然后把任务状态改为 `reviewing`

### 5.2 mock 模式要求（`MODEL_VARIANT=mock`，联调前必须就绪）

- 不加载任何模型，CPU 运行，每个 patch `sleep(0.3)` 模拟耗时，让进度条能看到在走
- 在影像 bbox 内**按网格生成块状随机多边形**（比如把 bbox 切成 8×8 的格子，每格随机分配 1..7 中的一类，再对相邻同类格子做 union）。这样地图看上去像真实结果，统计和编辑也都能测试
- `confidence` 在 0.3–0.99 之间随机取值，保证一部分 < 0.5，用来测试"低置信度"红色提示
- 支持环境变量 `MOCK_FAIL_RATE=0.0`，设成 > 0 时按概率失败，用来测试失败重试和 `failed` 状态

### 5.3 真模型阶段（算法负责人，后置）

只替换 inference 容器的内部实现，§5.1 的对外接口不变：
1. rasterio 按 `Window` 流式读取 1024×1024 的 patch（重叠率等参数由算法侧自己决定），边界用 reflect 方式填充
2. mmseg 推理，输出 0..6 → argmax
3. 拼接整幅 mask 后矢量化（用 `rasterio.features.shapes` 结合影像的仿射变换，直接得到地理坐标）→ 转到 4326 → **class_id +1** → simplify
4. 发布进度到 Redis，最后回调 done

---

## 6. 页面 ↔ 接口对照（前端开发清单）

| 页面 | 路由 | 调用的接口 | 优先级 |
|---|---|---|:-:|
| P1 登录 | `/login` | 1, 3（注册入口用 2） | P0 |
| P2 任务列表 | `/tasks` | 6, 5（新建弹窗）, 9 | P0 |
| P3 任务详情 | `/tasks/:id` | 7, 13, 16, 17/18, 19, 10, 11, 8 | P0 |
| P4 上传 | `/tasks/:id/upload` | 12, 13, 14 | P0 |
| P5 地图编辑 | `/tasks/:id/edit` | 7, 13, 15, 20, 21, 22, 23, 27, 10, 11 | P0 |
| P6 统计 | `/tasks/:id/stats` | 27, 28 | P0 |
| P7 版本对比 | `/tasks/:id/versions` | 24, 25, 26 | P1 |
| P8 报告预览 | `/tasks/:id/report` | 27, 29, 30 | P2 |
| P9 系统设置 | `/settings` | 31, 32 | P2 |
| P10 404 | `/*` | — | P0 |

**前端按钮显隐规则**（根据 `task.status` 和 `user.role` 决定，后端同样要校验，不能只依赖前端隐藏）：
- "开始 AI 分析"：status ∈ {uploading, failed}
- "编辑工具栏"（画笔/橡皮/选择/移动）：status = reviewing，并且（是 owner 或者 role ∈ {reviewer, admin}）
- "提交审核"：status = reviewing，并且是 owner
- "通过 / 驳回"：status = reviewing，并且 role ∈ {reviewer, admin}
- "导出 / 统计"：status ∈ {reviewing, done}

---

## 7. 演示闭环的最小集合（P0 验收线）

下面这条路径能在页面上完整走通，就说明前后端 P0 完成了：

```
登录(1,3) → 新建任务(5) → 上传 GeoTIFF(12,15) → 开始分析(16) → 进度走到 100%(17)
→ 地图出现 7 色多边形(20) → 悬停看属性卡 → 画一个新多边形改成建筑(21)
→ 改一个类别(22) → 删一个(23) → Ctrl+Z 撤销 → 统计页数字变化(27)
→ 提交审核(10) → 审核员登录 → 通过(11) → 导出 GeoJSON 并在 QGIS 中打开(28)
```

---

## 8. 待组长确认的问题

| # | 问题 | 本文暂定 |
|:-:|---|---|
| Q1 | 《课设说明》F2 要求"宽高必须是 1024 的倍数"，但又说边界用反射填充，两者矛盾 | 不要求 1024 倍数，用 reflect 填充 |
| Q2 | 切片参数：项目说明写 1024 + 50% 重叠，课设说明写 768/512 滑窗 | 契约只约定 `patches_count` 按 1024 无重叠计算（只用于进度显示），实际滑窗参数由算法侧决定 |
| Q3 | 课设说明 §12 写"8 个有效类、内部 0..7、恢复 1..8" | 是比赛侧的笔误，课设统一为 7 类，模型输出 0..6，入库 1..7 |
| Q4 | 原 API 表写"新增多边形(审核员)" | owner、reviewer、admin 都可以编辑 |
| Q5 | 原 24 个接口缺少审核流程、预览底图、用户管理接口 | 补了 9 个 [扩展] 接口，见 §4 总览 |
| Q6 | 多边形 id 要跨版本稳定 | 需要 D 在 polygons 表中增加或确认稳定 id 列（具体方案见 [00-backend-guide.md](./00-backend-guide.md) §3.1 和 §10） |
| Q7 | 算法后置期间 mock 由谁写 | 建议由 A 在搭 Celery 链路时顺手写（约 50 行），算法负责人后续替换 |

---

## 变更记录

| 版本 | 日期 | 修改人 | 内容 |
|---|---|---|---|
| v1.0 | 2026-12-06 | C（前端/算法） | 初稿 |
| v1.1 | 2026-12-08 | 整合 | [扩展] 新增 §4.9 站内通知：assignee 改为系统用户校验、`GET /users/pickable`、`GET /tasks?assigned=true`、`GET /notifications`、`POST /notifications/{id}/read`、`POST /notifications/read-all`、`WS /api/v1/ws/notifications` |
| v1.2 | 2026-12-08 | 整合 | [扩展] 新增 §4.10 图斑级审核问题：`GET/POST /tasks/{id}/issues`、`POST /issues/{id}/fix|resolve|cancel`；阻断问题未清零时 approve 返回 422 |
