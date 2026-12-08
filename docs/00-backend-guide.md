# LAI-LCS 后端实现指南 v1.0

> **配套文件**：[00-api-contract.md](./00-api-contract.md)（接口契约，规定"做什么"）
> **本文规定"怎么做"**：目录怎么分、每个文件写哪些函数、关键 SQL 和流程怎么写、写到什么程度算完成。
>
> 读法：先通读 §0–§2（所有后端同学，约 15 分钟），再只看自己名下的章节：
> **A → §4　D → §3 + §5　E → §6 + §7**。
>
> 如果组长仓库里已经有骨架代码，**文件路径以骨架为准**，本文的函数拆分和逻辑照样适用。
> 本文中带 ⚠️ 的地方是**与原设计不同、需要组长拍板**的改动，集中列在 §10。

---

## 0. 分工总览与开工顺序

| 人 | 负责模块 | 对应契约接口编号 | 第一件事 |
|---|---|---|---|
| **D** | 数据库表、存储过程、多边形、版本、统计 | 20–27 | 建表和存储过程（§3），**全组都在等这一步** |
| **A** | 公共基础、认证、任务、影像、推理编排、mock 推理、用户 | 1–19、31–32、§5 内部接口 | 公共基础（§2），然后认证 |
| **E** | 导出、报告、测试框架 | 28–30 | 测试框架和造测试数据（§7），然后 GeoJSON 导出 |

```
第1周:  D 建表+存储过程 ──┐
        A 公共基础+认证+任务 ┼─→ 第1周周五: /docs 里能登录、建任务
        E 测试框架+造测试tif ┘
第2周:  A 影像上传+预览+mock推理+Celery链路 ──→ 能"上传→分析→出多边形"
        D 多边形增删改查+统计                ──→ 能编辑、能看面积
        E GeoJSON 导出                        ──→ 能导出
        ──→ 第2周周五: 前端关掉 mock,联调 P0 闭环(契约 §7)
第3周:  P1 项(版本列表/回退/重叠裁剪/WS/取消/Shapefile/KML)
第4周:  P2 项(报告/用户管理/refresh) + 补测试 + 写过程文档
```

**一个接口什么时候算完成**（Definition of Done，所有人通用）：
1. 请求和响应字段与契约**逐字一致**（字段名、类型、null 规则）
2. 契约中列出的错误码都能触发，并且返回统一错误格式
3. 至少有 1 个正常用例和 2 个异常用例的 pytest 通过
4. 在 `/docs` 页面可见，并且写了 `response_model`
5. 乱传参数时返回 4xx，不会出现 500

---

## 1. 技术选型（按《课设说明》§2 锁定的版本）

| 用途 | 库 | 说明 |
|---|---|---|
| Web 框架 | FastAPI 0.104 | 路由函数用普通 `def`（同步）。FastAPI 会把它放到线程池里运行，不用写 async |
| ORM | SQLAlchemy 2.0 + GeoAlchemy2 | **只用同步 Session**，API 和 Celery 共用一套，最简单 |
| 数据库驱动 | psycopg2-binary | |
| 迁移 | Alembic | 迁移脚本由 D 维护 |
| 异步任务 | Celery 5.3 + Redis | broker 和 backend 都用 Redis |
| 认证 | python-jose（JWT）+ passlib[bcrypt] | bcrypt rounds=12 |
| 影像 | rasterio ≥1.3 | 读元数据、生成预览图 |
| 几何 | shapely 2.x、pyproj | Python 端校验几何、做坐标转换 |
| 导出 | geopandas（pyogrio 引擎） | 导出 Shapefile / KML |
| 报告 | reportlab + matplotlib | 需要中文字体文件，见 §6.3 |
| HTTP 客户端 | httpx | worker 调用推理服务 |
| 测试 | pytest + httpx（FastAPI TestClient） | |

> **为什么全用同步**：异步 SQLAlchemy 加 GeoAlchemy2 的坑多，组里多数人没写过；同步写法在课设的并发量下完全够用（k6 压测目标 P95 < 500ms 能达到）。

---

## 2. 后端目录结构与公共基础（A 负责，D/E 必读）

### 2.1 目录结构

```
backend/
├── app/
│   ├── main.py                  # 创建 FastAPI 应用、挂载路由、注册异常处理器
│   ├── config.py                # 从 .env 读取配置（pydantic BaseSettings）
│   ├── deps.py                  # 依赖注入：get_db / get_current_user / require_roles
│   ├── errors.py                # AppError + 全局异常处理器 + 数据库异常映射
│   ├── constants.py             # 类别表、角色、状态等常量（与契约 §2 一致）
│   ├── task_state.py            # 任务状态机 + 操作许可表
│   ├── schemas.py               # Pydantic 模型（对照契约 §3）
│   ├── security.py              # 密码哈希、JWT 签发与校验
│   ├── db/
│   │   ├── database.py          # engine + SessionLocal
│   │   ├── models.py            # ORM 模型
│   │   ├── schema/01-tables.sql # 建表 DDL（D）
│   │   └── init/02-procedures.sql # 存储过程（D）
│   ├── routers/
│   │   ├── auth.py      (A)     ├── users.py    (A)
│   │   ├── tasks.py     (A)     ├── images.py   (A)
│   │   ├── inference.py (A)     ├── internal.py (A)  # /internal/infer/{id}/done
│   │   ├── polygons.py  (D)     ├── versions.py (D)
│   │   ├── stats.py     (D)     ├── exports.py  (E)
│   │   └── reports.py   (E)
│   ├── services/                # 业务逻辑，路由函数只做参数解析和调用 service
│   │   ├── task_service.py      (A)
│   │   ├── image_service.py     (A)  # 读元数据、生成预览图
│   │   ├── polygon_service.py   (D)  # ★ E 导出时也调用这里的 list_features
│   │   ├── stats_service.py     (D)
│   │   ├── export_service.py    (E)
│   │   └── report_service.py    (E)
│   ├── worker/
│   │   ├── celery_app.py        (A)
│   │   ├── inference_task.py    (A)
│   │   └── report_task.py       (E)
│   └── inference/               # 推理服务（独立容器，端口 8001）
│       └── server.py            (A 先写 mock，算法负责人后续替换)
├── tests/                       (E 搭框架，各人写自己模块的测试)
├── alembic/
└── requirements.txt
```

**分层规则**（一定要守住，否则联调时互相改代码会冲突）：
- `routers/*` 只负责解析参数、调用 service、返回 schema。**不要在路由函数里写 SQL**
- `services/*` 负责业务逻辑和数据库操作；**不同人的模块之间只通过 service 函数调用**，不要直接查别人负责的表
- 所有错误都用 `raise AppError(...)` 抛出，**不要直接 `raise HTTPException`**

### 2.2 `config.py`

```python
from pydantic_settings import BaseSettings   # FastAPI 0.104 配 pydantic v2；如果骨架用 pydantic v1，就从 pydantic 导入 BaseSettings

class Settings(BaseSettings):
    DATABASE_URL: str = "postgresql+psycopg2://laics:laics@db:5432/laics"
    REDIS_URL: str = "redis://redis:6379/0"
    JWT_SECRET: str                          # 必须在 .env 里配置，不允许有默认值
    ACCESS_TOKEN_HOURS: int = 24
    REFRESH_TOKEN_DAYS: int = 7
    DATA_DIR: str = "/data"                  # 下面有 uploads/ previews/ results/ reports/ 子目录
    MAX_UPLOAD_MB: int = 200
    MAX_IMAGES_PER_TASK: int = 50
    INFERENCE_URL: str = "http://inference:8001"
    INTERNAL_TOKEN: str                      # backend 与 inference 之间的共享密钥
    BACKEND_INTERNAL_URL: str = "http://backend:8000"
    CORS_ORIGINS: list[str] = ["http://localhost:3000", "http://localhost:5173"]

settings = Settings()
```

`/data` 目录是 backend、worker、inference 三个容器**共享的 volume**，在 docker-compose 里三处都要挂载同一个卷。

### 2.3 `errors.py` —— 统一错误格式（契约 §1.4）

```python
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError

class AppError(Exception):
    def __init__(self, status: int, code: str, message: str, details=None):
        self.status, self.code, self.message, self.details = status, code, message, details

# 常用错误的快捷函数
def not_found(what="资源"):        return AppError(404, "NOT_FOUND", f"{what}不存在")
def forbidden():                   return AppError(403, "FORBIDDEN", "无权限执行此操作")
def state_invalid(status: str):    return AppError(409, "TASK_STATE_INVALID", f"当前任务状态({status})不允许此操作")
def version_conflict():            return AppError(409, "VERSION_CONFLICT", "数据已被他人修改，请刷新后重试")

def _body(code, message, details=None):
    return {"code": code, "message": message, "details": details}

def register_handlers(app):
    @app.exception_handler(AppError)
    async def _app(_: Request, e: AppError):
        return JSONResponse(_body(e.code, e.message, e.details), status_code=e.status)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, e: RequestValidationError):
        details = [{"field": ".".join(str(x) for x in err["loc"][1:]), "message": err["msg"]} for err in e.errors()]
        return JSONResponse(_body("VALIDATION_ERROR", "参数校验失败", details), status_code=422)

    @app.exception_handler(Exception)
    async def _unknown(_: Request, e: Exception):
        # 记录日志（带堆栈），但响应里不能带堆栈
        import logging; logging.exception("unhandled")
        return JSONResponse(_body("INTERNAL_ERROR", "服务器内部错误"), status_code=500)

# 存储过程用 RAISE EXCEPTION '<CODE>' 报错，这里把它翻译成 AppError
_DB_CODES = {
    "VERSION_CONFLICT": (409, "数据已被他人修改，请刷新后重试"),
    "GEOMETRY_INVALID": (422, "几何图形不合法"),
    "NOT_FOUND":        (404, "资源不存在"),
    "VALIDATION_ERROR": (422, "参数校验失败"),
}
def map_db_error(e: DBAPIError) -> AppError:
    msg = getattr(getattr(e.orig, "diag", None), "message_primary", "") or ""
    if msg in _DB_CODES:
        status, text = _DB_CODES[msg]
        return AppError(status, msg, text)
    raise e   # 不认识的错误继续抛出，最终变成 500
```

> 注意：`HTTPException`（比如 FastAPI 自己抛出的 404 路由不存在）也要转换成统一格式，再加一个 `StarletteHTTPException` 的 handler 即可。

### 2.4 `deps.py` —— 数据库会话、当前用户、角色校验

```python
def get_db():
    db = SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

def get_current_user(authorization: str = Header(None), db: Session = Depends(get_db)) -> User:
    # 1. 检查 "Bearer xxx" 格式；没有就抛 AppError(401, "AUTH_TOKEN_INVALID", "请先登录")
    # 2. security.decode_token(token, expected_type="access")，失败同上
    # 3. 用 sub 查询用户；用户不存在或 is_active=False 也返回 401
    ...

def require_roles(*roles: str):
    def _dep(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise forbidden()
        return user
    return _dep
# 用法：user = Depends(require_roles("reviewer", "admin"))
```

**任务级权限**由 A 在 `task_service.py` 中统一提供，D/E **必须调用它**，不要自己另写：

```python
def get_task_for_view(db, task_id, user) -> Task:
    """看：surveyor 只能看自己的任务，看别人的任务返回 404（不暴露该任务存在）。reviewer/admin 可以看全部"""

def get_task_for_edit(db, task_id, user, lock=False) -> Task:
    """改多边形：先按"看"的规则校验，再要求 owner 或者 role 为 reviewer/admin，否则返回 403。
       lock=True 时使用 SELECT ... FOR UPDATE"""

def get_task_for_owner_action(db, task_id, user, lock=False) -> Task:
    """上传、推理、提交审核、删除：要求 owner 或 admin"""
```

### 2.5 `task_state.py` —— 状态机（契约 §2.2 的代码版）

```python
TRANSITIONS: dict[str, set[str]] = {
    "pending":   {"uploading"},
    "uploading": {"pending", "inferring"},          # 影像删光时回到 pending
    "inferring": {"reviewing", "failed", "uploading"},  # 成功 / 失败 / 取消
    "failed":    {"inferring", "pending"},          # 重试 / 影像删光
    "reviewing": {"done"},
    "done":      set(),                             # P2 时再加 {"reviewing"}（重新打开）
}

ALLOWED: dict[str, set[str]] = {   # 操作 → 允许的状态，直接照抄契约 §2.2 的表
    "patch_task":   {"pending", "uploading", "inferring", "reviewing", "failed"},
    "delete_task":  {"pending", "uploading", "reviewing", "done", "failed"},
    "upload":       {"pending", "uploading", "failed"},
    "infer":        {"uploading", "failed"},
    "cancel":       {"inferring"},
    "edit_polygon": {"reviewing"},
    "review":       {"reviewing"},
    "read_result":  {"reviewing", "done"},
}

def ensure_action(task, action: str):
    if task.status not in ALLOWED[action]:
        raise state_invalid(task.status)

def transition(task, to: str):
    if to not in TRANSITIONS[task.status]:
        raise state_invalid(task.status)
    task.status = to
```

> E 在画 `docs/02-srs.md` 的状态机图时，**直接照这两个字典画**，保证图和代码一致。

### 2.6 `constants.py`

```python
CLASSES = {  # class_id: (key, 中文名)，与契约 §2.3 一致
    1: ("background", "背景"), 2: ("building", "建筑"), 3: ("road", "道路"),
    4: ("water", "水体"), 5: ("barren", "裸地"), 6: ("vegetation", "植被"), 7: ("agriculture", "农田"),
}
VALID_CLASS_IDS = set(CLASSES)          # {1..7}，接口只接受这几个值
MU_PER_M2 = 1 / 666.6667
```

---

## 3. 数据库（D 负责）

### 3.1 表结构 ⚠️

和《课设说明》§5 的 6 张表相比，有 **4 处改动**，原因写在每张表的注释里（§10 Q1–Q3 需要组长确认）：

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()

CREATE TABLE users (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username      varchar(32)  NOT NULL UNIQUE,
    password_hash varchar(100) NOT NULL,
    display_name  varchar(50),
    role          varchar(16)  NOT NULL DEFAULT 'surveyor'
                  CHECK (role IN ('surveyor','reviewer','admin')),
    is_active     boolean      NOT NULL DEFAULT true,
    created_at    timestamptz  NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name            varchar(50)  NOT NULL UNIQUE,      -- 硬删除，所以直接用 UNIQUE
    description     varchar(500),
    assignee        varchar(50),
    deadline        date,
    status          varchar(16)  NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','uploading','inferring','reviewing','done','failed')),
    owner_id        uuid NOT NULL REFERENCES users(id),
    current_version int  NOT NULL DEFAULT 0,
    bbox            geometry(Polygon, 4326),           -- 所有影像 bbox 的并集外接矩形
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE images (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id       uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    filename      varchar(255) NOT NULL,
    file_path     text NOT NULL,
    preview_path  text,
    size_bytes    bigint NOT NULL,
    width         int NOT NULL,
    height        int NOT NULL,
    crs           varchar(64) NOT NULL,
    resolution_m  double precision,
    bbox          geometry(Polygon, 4326) NOT NULL,
    patches_count int NOT NULL,
    captured_at   timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_images_task ON images(task_id);

-- ⚠️ 改动1：新增 task_id 和 batch_id 两列。
-- 每次点"开始分析"生成一个 batch_id，进度接口只统计最新一批，不会和历史记录混在一起
CREATE TABLE inferences (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id       uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    image_id      uuid NOT NULL REFERENCES images(id) ON DELETE CASCADE,
    batch_id      uuid NOT NULL,
    status        varchar(16) NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
    model         varchar(64),
    tta           boolean NOT NULL DEFAULT false,
    patches_total int NOT NULL DEFAULT 0,
    patches_done  int NOT NULL DEFAULT 0,
    current_patch int,
    result_path   text,                 -- 回调送来的 features 先存成文件，等整批完成后统一入库
    error         text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    started_at    timestamptz,
    finished_at   timestamptz
);
CREATE INDEX idx_inferences_batch ON inferences(task_id, batch_id);

-- ⚠️ 改动2：多边形版本化采用"有效区间"模型（替代"每个版本存一份完整快照"）
--   feature_id：稳定 ID，同一地块跨版本不变（契约要求的 id 就是它）
--   [valid_from, valid_to)：这一行在哪些版本中有效；valid_to 为 NULL 表示到当前版本仍有效
--   第 v 版的快照 = valid_from <= v AND (valid_to IS NULL OR valid_to > v)
-- 好处：改 1 个多边形只多 1 行（快照模式要把 5000 行全复制一遍）；任何历史版本都能一条 SQL 查出来
CREATE TABLE polygons (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- 行 ID（内部使用）
    feature_id  uuid NOT NULL,                                -- 对外暴露的 id
    task_id     uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    class_id    smallint NOT NULL CHECK (class_id BETWEEN 0 AND 8),
    confidence  real CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
    source      varchar(8) NOT NULL CHECK (source IN ('ai','manual')),
    geometry    geometry(MultiPolygon, 4326) NOT NULL,
    valid_from  int NOT NULL,
    valid_to    int,
    reason      varchar(200),
    modified_by uuid REFERENCES users(id),
    modified_at timestamptz NOT NULL DEFAULT now(),
    CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX idx_polygons_task_ver ON polygons(task_id, valid_from, valid_to);  -- 对应原设计的 (task_id, version) 复合索引
CREATE INDEX idx_polygons_geom     ON polygons USING GIST (geometry);
CREATE UNIQUE INDEX uq_polygons_current ON polygons(feature_id) WHERE valid_to IS NULL;  -- 同一地块同一时刻只能有 1 行有效

-- 版本审计表：每个"数据版本"一行（版本号每 +1 就写一行）
CREATE TABLE versions (
    id            serial PRIMARY KEY,
    task_id       uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    version       int  NOT NULL,
    change_type   varchar(16) NOT NULL
                  CHECK (change_type IN ('ai_infer','create','update','delete','restore')),
    change_log    text,
    changed_by    uuid REFERENCES users(id),
    changed_at    timestamptz NOT NULL DEFAULT now(),
    polygon_count int NOT NULL DEFAULT 0,
    affected_ids  uuid[] NOT NULL DEFAULT '{}',
    UNIQUE (task_id, version)
);

-- ⚠️ 改动3：新增审核记录表。
-- 提交、通过、驳回不改变数据版本号，如果写进 versions 表会违反 UNIQUE(task_id, version)，所以单独建表。
-- 版本列表接口把两张表合并（UNION）后返回，前端看到的效果和契约一致
CREATE TABLE reviews (
    id          serial PRIMARY KEY,
    task_id     uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    version     int  NOT NULL,                      -- 审核时任务所处的版本
    action      varchar(8) NOT NULL CHECK (action IN ('submit','approve','reject')),
    comment     text,
    reviewer_id uuid NOT NULL REFERENCES users(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_reviews_task ON reviews(task_id, created_at DESC);

-- ⚠️ 改动4：面积计算收敛到一个函数里。属性卡、统计、导出、报告全部调用它，保证数值一致
CREATE OR REPLACE FUNCTION fn_area_m2(g geometry) RETURNS double precision
LANGUAGE sql IMMUTABLE AS $$
    SELECT ST_Area(ST_Transform(g, 4526));
$$;
```

> **关于 EPSG:4526，请 D 核实后决定**：4526 是 CGCS2000 3 度带高斯投影第 38 带（中央经线 114°E），在 112.5°E–115.5°E 范围内最准。如果测区离 114°E 较远（比如江浙一带约 120°E），面积误差会接近 1%，碰到验收"±1%"的边界。两种解决办法：①按测区经度换成对应的 3 度带 EPSG（4513–4533）；②改成 `ST_Area(g::geography)`（椭球面积，全球都准）。**无论选哪种，只改 `fn_area_m2` 这一处**。

### 3.2 存储过程 `sp_commit_version`（所有多边形写操作的唯一入口）

原设计中它是 PROCEDURE，这里改成 FUNCTION，因为调用方需要拿到新版本号和受影响的 id，FUNCTION 才能返回值。

`p_ops` 是一个 JSON 数组，每一项代表一个操作：

```json
[
  {"op": "create", "class_id": 2, "geometry": {…}, "confidence": null, "source": "manual", "reason": "…", "clip": true},
  {"op": "update", "feature_id": "…", "class_id": 2, "geometry": {…}, "reason": "…", "clip": true},
  {"op": "delete", "feature_id": "…", "reason": "…"}
]
```

```sql
CREATE OR REPLACE FUNCTION sp_commit_version(
    p_task_id      uuid,
    p_base_version int,      -- 乐观锁；传 NULL 表示跳过（仅 worker 写入 AI 结果时这样做）
    p_change_type  text,     -- ai_infer / create / update / delete
    p_change_log   text,
    p_user_id      uuid,     -- 写入 AI 结果时为 NULL
    p_ops          jsonb
) RETURNS TABLE (o_version int, o_affected uuid[])
LANGUAGE plpgsql AS $$
DECLARE
    v_cur      int;
    v_new      int;
    v_op       jsonb;
    v_kind     text;
    v_fid      uuid;
    v_geom     geometry;
    v_class    smallint;
    v_conf     real;
    v_source   text;
    v_old      polygons%ROWTYPE;
    v_other    polygons%ROWTYPE;
    v_diff     geometry;
    v_affected uuid[] := '{}';
BEGIN
    -- 1. 锁住任务行：同一任务的写操作串行执行，版本号不会冲突
    SELECT t.current_version INTO v_cur FROM tasks t WHERE t.id = p_task_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    IF p_base_version IS NOT NULL AND p_base_version <> v_cur THEN
        RAISE EXCEPTION 'VERSION_CONFLICT';
    END IF;
    v_new := v_cur + 1;

    -- 2. 逐个执行操作
    FOR v_op IN SELECT value FROM jsonb_array_elements(p_ops) LOOP
        v_kind := v_op->>'op';
        v_fid  := COALESCE((v_op->>'feature_id')::uuid, gen_random_uuid());
        v_old  := NULL;

        -- update / delete：先把当前有效的那一行"关闭"
        IF v_kind IN ('update', 'delete') THEN
            SELECT * INTO v_old FROM polygons
             WHERE task_id = p_task_id AND feature_id = v_fid AND valid_to IS NULL
             FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
            UPDATE polygons SET valid_to = v_new WHERE id = v_old.id;
        END IF;

        -- create / update：插入新的一行
        IF v_kind IN ('create', 'update') THEN
            IF v_op ? 'geometry' THEN
                v_geom := ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(v_op->>'geometry'), 4326));
            ELSIF v_kind = 'update' THEN
                v_geom := v_old.geometry;
            ELSE
                RAISE EXCEPTION 'GEOMETRY_INVALID';
            END IF;
            IF ST_IsEmpty(v_geom) OR NOT ST_IsValid(v_geom) THEN
                RAISE EXCEPTION 'GEOMETRY_INVALID';
            END IF;

            IF v_kind = 'create' THEN
                v_class  := (v_op->>'class_id')::smallint;
                v_conf   := (v_op->>'confidence')::real;
                v_source := COALESCE(v_op->>'source', 'manual');
            ELSE
                v_class  := COALESCE((v_op->>'class_id')::smallint, v_old.class_id);
                v_conf   := v_old.confidence;     -- 契约规定：修改后保留原来的 AI 置信度
                v_source := 'manual';
            END IF;
            IF v_class IS NULL OR v_class NOT BETWEEN 1 AND 7 THEN RAISE EXCEPTION 'VALIDATION_ERROR'; END IF;

            INSERT INTO polygons (id, feature_id, task_id, class_id, confidence, source,
                                  geometry, valid_from, valid_to, reason, modified_by, modified_at)
            VALUES (gen_random_uuid(), v_fid, p_task_id, v_class, v_conf, v_source,
                    v_geom, v_new, NULL, v_op->>'reason', p_user_id, now());

            -- 3.（P1）重叠裁剪：从其他多边形中扣掉新几何覆盖的部分
            IF COALESCE((v_op->>'clip')::boolean, false) THEN
                FOR v_other IN
                    SELECT * FROM polygons
                     WHERE task_id = p_task_id AND valid_to IS NULL AND feature_id <> v_fid
                       AND ST_Intersects(geometry, v_geom) AND NOT ST_Touches(geometry, v_geom)
                     FOR UPDATE
                LOOP
                    UPDATE polygons SET valid_to = v_new WHERE id = v_other.id;
                    v_diff := ST_Multi(ST_CollectionExtract(
                                  ST_MakeValid(ST_Difference(v_other.geometry, v_geom)), 3));
                    IF NOT ST_IsEmpty(v_diff) THEN
                        INSERT INTO polygons (id, feature_id, task_id, class_id, confidence, source,
                                              geometry, valid_from, valid_to, reason, modified_by, modified_at)
                        VALUES (gen_random_uuid(), v_other.feature_id, p_task_id, v_other.class_id,
                                v_other.confidence, v_other.source, v_diff, v_new, NULL,
                                v_other.reason, v_other.modified_by, v_other.modified_at);
                    END IF;
                    v_affected := v_affected || v_other.feature_id;
                END LOOP;
            END IF;
        END IF;

        IF v_kind NOT IN ('create', 'update', 'delete') THEN
            RAISE EXCEPTION 'VALIDATION_ERROR';
        END IF;
        v_affected := v_affected || v_fid;
    END LOOP;

    v_affected := ARRAY(SELECT DISTINCT unnest(v_affected));

    -- 4. 写审计记录、更新版本指针（和上面的操作在同一个事务里）
    INSERT INTO versions (task_id, version, change_type, change_log, changed_by, changed_at,
                          polygon_count, affected_ids)
    VALUES (p_task_id, v_new, p_change_type, p_change_log, p_user_id, now(),
            (SELECT count(*) FROM polygons WHERE task_id = p_task_id AND valid_to IS NULL),
            CASE WHEN p_change_type = 'ai_infer' THEN '{}'::uuid[] ELSE v_affected END);

    UPDATE tasks SET current_version = v_new, updated_at = now() WHERE id = p_task_id;

    RETURN QUERY SELECT v_new, v_affected;
END $$;
```

### 3.3 存储过程 `sp_restore_version`（回退，P1）

```sql
CREATE OR REPLACE FUNCTION sp_restore_version(
    p_task_id uuid, p_base_version int, p_target int, p_user_id uuid, p_reason text
) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE v_cur int; v_new int; v_ids uuid[];
BEGIN
    SELECT current_version INTO v_cur FROM tasks WHERE id = p_task_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    IF p_base_version <> v_cur THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
    IF p_target < 1 OR p_target >= v_cur THEN RAISE EXCEPTION 'VALIDATION_ERROR'; END IF;
    v_new := v_cur + 1;

    -- 关闭当前所有有效行
    UPDATE polygons SET valid_to = v_new WHERE task_id = p_task_id AND valid_to IS NULL;
    -- 把目标版本的快照复制成新版本（feature_id 保持不变）
    INSERT INTO polygons (id, feature_id, task_id, class_id, confidence, source,
                          geometry, valid_from, valid_to, reason, modified_by, modified_at)
    SELECT gen_random_uuid(), feature_id, task_id, class_id, confidence, source,
           geometry, v_new, NULL, reason, modified_by, modified_at
      FROM polygons
     WHERE task_id = p_task_id AND valid_from <= p_target
       AND (valid_to IS NULL OR valid_to > p_target);

    SELECT array_agg(feature_id) INTO v_ids FROM polygons WHERE task_id = p_task_id AND valid_to IS NULL;
    INSERT INTO versions (task_id, version, change_type, change_log, changed_by, polygon_count, affected_ids)
    VALUES (p_task_id, v_new, 'restore', p_reason, p_user_id,
            COALESCE(array_length(v_ids, 1), 0), COALESCE(v_ids, '{}'));
    UPDATE tasks SET current_version = v_new, updated_at = now() WHERE id = p_task_id;
    RETURN v_new;
END $$;
```

### 3.4 存储过程 `sp_recalc_task_stats`（统计的唯一入口）

参数都有默认值，所以 README 里写的 `sp_recalc_task_stats('<uuid>')` 这种单参数调用仍然可用。

```sql
CREATE OR REPLACE FUNCTION sp_recalc_task_stats(
    p_task_id uuid,
    p_version int      DEFAULT NULL,   -- NULL = 当前版本
    p_bbox    geometry DEFAULT NULL,   -- 视野范围（4326）；NULL = 整个任务
    p_ids     uuid[]   DEFAULT NULL    -- 选中的 feature_id；NULL = 不过滤
) RETURNS TABLE (class_id smallint, area_m2 numeric, area_mu numeric, polygon_count bigint)
LANGUAGE sql STABLE AS $$
    WITH v AS (
        SELECT COALESCE(p_version, (SELECT current_version FROM tasks WHERE id = p_task_id)) AS ver
    ),
    p AS (
        SELECT pg.class_id AS cid,
               CASE WHEN p_bbox IS NULL THEN pg.geometry
                    ELSE ST_Intersection(pg.geometry, p_bbox) END AS g
          FROM polygons pg, v
         WHERE pg.task_id = p_task_id
           AND pg.valid_from <= v.ver AND (pg.valid_to IS NULL OR pg.valid_to > v.ver)
           AND (p_bbox IS NULL OR ST_Intersects(pg.geometry, p_bbox))
           AND (p_ids  IS NULL OR pg.feature_id = ANY (p_ids))
    )
    SELECT c.cid::smallint,
           ROUND(COALESCE(SUM(fn_area_m2(p.g)), 0)::numeric, 2),
           ROUND((COALESCE(SUM(fn_area_m2(p.g)), 0) / 666.6667)::numeric, 4),
           COUNT(p.g)
      FROM generate_series(1, 7) AS c(cid)
      LEFT JOIN p ON p.cid = c.cid
     GROUP BY c.cid
     ORDER BY c.cid;
$$;
```

### 3.5 `db/database.py`

```python
engine = create_engine(settings.DATABASE_URL, pool_size=10, max_overflow=20, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

@contextmanager
def sync_session():          # 给 Celery worker 使用
    db = SessionLocal()
    try:
        yield db; db.commit()
    except Exception:
        db.rollback(); raise
    finally:
        db.close()
```

### 3.6 D 的第一周验收

- [ ] `docker compose up -d` 后 db 容器 healthy；`alembic upgrade head` 能建出 7 张表（含 reviews）
- [ ] 种子账号 admin/admin123，另外再加 `surveyor1/123456`、`reviewer1/123456` 两个测试账号
- [ ] 手工执行一遍：插入一个 task → 调用 `sp_commit_version` 用 create 写 3 个多边形 → 用 update 改 1 个 → 用 delete 删 1 个 → 分别查询 v1、v2、v3 的快照，数量依次为 3、3、2 → 调用 `sp_recalc_task_stats` 结果正确
- [ ] 把上面这段 SQL 保存成 `tests/sql/smoke.sql`，以后改了存储过程就重新跑一遍

---

## 4. A 的模块

### 4.1 认证 `routers/auth.py` + `security.py`（契约 1–4）

```python
# security.py
pwd = CryptContext(schemes=["bcrypt"], bcrypt__rounds=12)
def hash_password(p): return pwd.hash(p)
def verify_password(p, h): return pwd.verify(p, h)

def create_token(user_id: str, role: str, kind: Literal["access", "refresh"]) -> str:
    exp = now + (24h if kind == "access" else 7d)
    return jwt.encode({"sub": user_id, "role": role, "type": kind, "exp": exp}, settings.JWT_SECRET, "HS256")

def decode_token(token, expected_type) -> dict:
    # jwt.decode 失败，或者 payload["type"] 不等于 expected_type → AppError(401, "AUTH_TOKEN_INVALID", "登录已过期，请重新登录")
```

- **login**：按用户名查用户 → 校验密码 → 检查 `is_active` → 签发两个 token，同时返回 user。用户名不存在和密码错误**返回同样的错误信息**，避免泄露哪些用户名存在
- **register**：校验用户名格式 → 用户名已存在返回 409 `USERNAME_TAKEN`（捕获 IntegrityError，不要先查再插，那样有并发竞态）→ role 固定为 surveyor
- **refresh**（P2）：decode 时要求 `type == "refresh"`，然后重新签发一对 token

### 4.2 任务 `routers/tasks.py` + `services/task_service.py`（契约 5–11）

| 函数 | 要点 |
|---|---|
| `create_task(db, user, body)` | `name.strip()`；插入；捕获 `IntegrityError`，唯一约束冲突时返回 409 `TASK_NAME_DUPLICATED` |
| `list_tasks(db, user, filters)` | surveyor 自动加 `owner_id = user.id` 条件；`status` 用逗号分隔后做 `IN` 查询；`keyword` 用 `ILIKE '%kw%'`（**参数化**，不要拼字符串，这一项 F1 会测 SQL 注入）；用 `count()` 查 total |
| `to_task_schema(db, task)` | 组装契约中的 `Task`：`owner` 关联 users 表；`image_count` 用 count 查询；`bbox` 用 `ST_AsGeoJSON` 转成数组；`last_review` 取 reviews 表最新一条 |
| `patch_task` | `ensure_action(task, "patch_task")`；只允许改 4 个字段；请求体里带了 status 就忽略或返回 422 |
| `delete_task` | `get_task_for_owner_action`；`ensure_action(task, "delete_task")`；数据库靠 CASCADE 级联删除；**还要删掉磁盘文件** `/data/uploads/{task_id}/`、`/data/previews/...`（在事务提交后再删） |
| `submit(db, user, task_id, comment)` | owner 才能提交；`ensure_action(task, "review")`；往 reviews 表插一条 `action='submit'`、`version=current_version` |
| `review(db, user, task_id, action, comment)` | 要求 reviewer/admin 角色；reject 时 comment 为空返回 422；approve 时 `transition(task, "done")`；最后插入 reviews 记录 |

### 4.3 影像 `routers/images.py` + `services/image_service.py`（契约 12–15）

**上传 `upload_images(db, user, task_id, files: list[UploadFile])`**：

```
1. task = get_task_for_owner_action(..., lock=True)；ensure_action(task, "upload")
2. 如果 已有影像数 + len(files) > 50 → 400 IMAGE_LIMIT_EXCEEDED（整个请求直接失败）
3. 逐个处理文件（单个文件失败就放进 failed 列表，继续处理下一个）:
   a. 扩展名不是 .tif/.tiff → failed: IMAGE_FORMAT_INVALID
   b. 流式写盘到 /data/uploads/{task_id}/{image_id}.tif，每次 1MB，累计超过 200MB 就停止并删除文件
      → failed: IMAGE_TOO_LARGE
      （不要用 await file.read() 一次性读进内存，200MB × 多个文件会把内存撑爆）
   c. meta = read_geotiff_meta(path)；打开失败 → IMAGE_FORMAT_INVALID；crs 为 None → IMAGE_NO_CRS（失败时都要删掉文件）
   d. 生成预览图 make_preview(path) → /data/previews/{image_id}.png
   e. 插入 images 记录
4. 有任何文件成功并且 task.status == "pending" → transition(task, "uploading")
5. 更新 task.bbox = 所有影像 bbox 的外接矩形：ST_Envelope(ST_Union(bbox))
6. 返回 201 {uploaded, failed}
```

**读取元数据**：

```python
def read_geotiff_meta(path) -> dict:
    with rasterio.open(path) as src:
        if src.crs is None:
            raise AppError(400, "IMAGE_NO_CRS", "影像缺少坐标系，请使用带地理参考的 GeoTIFF")
        b3857 = transform_bounds(src.crs, "EPSG:3857", *src.bounds, densify_pts=21)
        bbox = transform_bounds("EPSG:3857", "EPSG:4326", *b3857)   # 和预览图范围严格一致
        res = src.res[0] if src.crs.is_projected else src.res[0] * 111_320   # 地理坐标系时粗略换算成米
        dt = src.tags().get("TIFFTAG_DATETIME")   # 格式 "2026:03:08 13:24:19"，没有就为 None
        return dict(width=src.width, height=src.height, crs=src.crs.to_string(),
                    resolution_m=res, bbox=bbox,
                    patches_count=math.ceil(src.width / 1024) * math.ceil(src.height / 1024),
                    captured_at=parse_tiff_dt(dt))
```

**生成预览图**（契约 15：**重投影到 3857**，最长边不超过 2048）：

```python
def make_preview(src_path, dst_png, max_side=2048):
    with rasterio.open(src_path) as src:
        dst_crs = "EPSG:3857"
        tf, w, h = calculate_default_transform(src.crs, dst_crs, src.width, src.height, *src.bounds)
        scale = max(w, h) / max_side
        if scale > 1:                               # 缩小：分辨率放大 scale 倍
            tf = tf * Affine.scale(scale)
            w, h = int(w / scale), int(h / scale)
        bands = min(src.count, 3)
        out = np.zeros((bands, h, w), dtype=np.float32)
        for i in range(bands):
            reproject(rasterio.band(src, i + 1), out[i], dst_transform=tf, dst_crs=dst_crs,
                      resampling=Resampling.bilinear, dst_nodata=0)
        alpha = np.zeros((h, w), dtype=np.uint8)    # 有效区域掩膜，nodata 区域透明
        reproject(src.dataset_mask(), alpha, src_transform=src.transform, src_crs=src.crs,
                  dst_transform=tf, dst_crs=dst_crs, resampling=Resampling.nearest)
        rgb = stretch_to_uint8(out)                 # 每个波段按 2%–98% 百分位拉伸，兼容 16 位影像
        if bands == 1: rgb = np.repeat(rgb, 3, axis=0)
        Image.fromarray(np.dstack([*rgb, alpha])).save(dst_png)
```

> 预览接口 `GET /images/{id}/preview`：校验能否查看该任务，然后 `FileResponse(preview_path, media_type="image/png")`。如果要支持 `?token=`，就在 `get_current_user` 里加一个"请求头没有 token 时读 query 参数 token"的分支。

### 4.4 推理编排（契约 16–19 + §5，**A 最核心的部分**）

整体流程（与《项目说明》§5 一致，这里细化到实现层面）：

```
POST /tasks/{id}/infer (API 进程)
  ├─ 锁任务行 → ensure_action("infer") → 检查有影像
  ├─ batch_id = uuid4()；每张影像插入一条 inferences(status=queued, patches_total=image.patches_count)
  ├─ transition(task, "inferring")；提交事务
  ├─ run_task_inference.delay(task_id, batch_id)        ← 一定要在事务提交之后再投递！
  └─ 返回 202 {task_id, inference_ids, patches_total}

Celery: run_task_inference(task_id, batch_id) (worker 进程)
  for 每条 inference(按 created_at 顺序，一次只推一张图，避免 GPU 被抢占):
      ok = run_one(inference)
      if 不 ok: 如果任务已经被取消就直接 return，否则 mark_failed(task) 后 return
  commit_results(task_id, batch_id)

run_one(inf):
  1. pubsub.subscribe("infer:progress:{inf.id}")        ← 先订阅，再调用 /infer，否则会漏掉前几条进度
  2. POST {INFERENCE_URL}/infer {inference_id, image_path, model, tta, callback_url}
     连接失败时由 Celery 自动重试 3 次（autoretry_for=(httpx.TransportError,), max_retries=3）
     3 次都失败 → inf.status=failed, error="推理服务不可用"
  3. inf.status=running, started_at=now, patches_total=响应中的 patches_total
  4. 循环 pubsub.get_message(timeout=1):
       收到进度消息 → 更新 inf.patches_done / current_patch（每条都直接写库，量不大）
       每轮循环重新读一次 inf.status:
         cancelled → return False
         failed（回调送来的失败）→ return False
         succeeded（回调已到达）→ return True
       超过 30 分钟 → inf.status=failed, error="推理超时" → return False

POST /internal/infer/{inference_id}/done (API 进程，routers/internal.py)
  1. 校验请求头 X-Internal-Token，不对就返回 403
  2. inf 已经是 cancelled → 直接返回 200，丢弃结果
  3. 请求体 status=failed → inf.status=failed, error=body.error, finished_at=now
  4. 请求体 status=succeeded → 把 features 写入 /data/results/{inf.id}.geojson，
     inf.result_path=该路径, status=succeeded, patches_done=patches_total, finished_at=now
  5. 返回 200（不在这里写多边形；入库由 worker 的 commit_results 统一完成）

commit_results(task_id, batch_id):
  1. 锁任务行；如果 task.status != "inferring"（比如已被取消）→ 放弃
  2. 读取本批所有 result_path，把 features 合并成 ops:
       [{"op":"create","class_id":f.class_id,"confidence":f.confidence,"geometry":f.geometry,"source":"ai"}]
  3. SELECT * FROM sp_commit_version(task_id, NULL, 'ai_infer', '模型 xxx 推理', NULL, ops)
  4. transition(task, "reviewing")
  （第 3、4 步在同一个事务里）
```

**进度接口 `GET /tasks/{id}/progress`**：查出该任务**最新一个 batch_id**（按 created_at 取最新）的全部 inferences，然后汇总：

| Progress 字段 | 计算方式 |
|---|---|
| `status` | 有 running → running；全部 queued → queued；有 failed → failed；有 cancelled → cancelled；全部 succeeded → 再看任务状态，已经是 reviewing 才返回 succeeded（多边形还没写完时仍然返回 running） |
| `patches_total/done` | 各条记录求和 |
| `percent` | `floor(done/total*100)`；status 不是 succeeded 时最多返回 99 |
| `eta_seconds` | `(now - 最早的 started_at) / done * (total - done)`，done 为 0 时返回 null |
| `current_image_id / current_patch` | 取 status 为 running 的那一条 |

**取消 `POST /cancel`**：锁任务行 → `ensure_action("cancel")` → 把本批 queued/running 的记录改成 cancelled → `transition(task, "uploading")`。worker 在下一轮循环中读到 cancelled 后自行退出；推理服务稍后送来的回调会被丢弃。

**WebSocket（P1）**：`/api/v1/ws/tasks/{id}/progress`，连接时校验 query 中的 token → 每秒调用一次 progress 计算函数，结果有变化才推送 → status 进入终态时推送最后一条并关闭连接。（每秒查库最简单，课设规模下够用，没必要再搞 Redis 订阅转发。）

### 4.5 mock 推理服务 `app/inference/server.py`（契约 §5.2，**第 2 周周一前完成**）

这份代码基本可以直接用；算法负责人以后只需要把 `_run_mock` 换成真实推理：

```python
import json, math, os, random, threading, time
import httpx, rasterio, redis
from fastapi import FastAPI
from pydantic import BaseModel
from rasterio.warp import transform_geom
from shapely.geometry import box, mapping
from shapely.ops import unary_union

app = FastAPI()
rds = redis.Redis.from_url(os.environ["REDIS_URL"])
INTERNAL_TOKEN = os.environ["INTERNAL_TOKEN"]
VARIANT = os.getenv("MODEL_VARIANT", "mock")

class InferReq(BaseModel):
    inference_id: str
    image_path: str
    model: str = "convnext-b-upernet"
    tta: bool = False
    callback_url: str

@app.get("/infer/health")
def health():
    return {"status": "ok", "model_variant": VARIANT, "device": "cpu", "model_loaded": True}

@app.post("/infer", status_code=202)
def infer(req: InferReq):
    with rasterio.open(req.image_path) as src:
        meta = (src.width, src.height, src.crs, src.transform)
    total = math.ceil(meta[0] / 1024) * math.ceil(meta[1] / 1024)
    threading.Thread(target=_run_mock, args=(req, *meta, total), daemon=True).start()
    return {"inference_id": req.inference_id, "patches_total": total}

def _run_mock(req, w, h, crs, tf, total):
    t0 = time.time()
    fail_at = random.randint(1, total) if random.random() < float(os.getenv("MOCK_FAIL_RATE", "0")) else None
    try:
        for i in range(1, total + 1):
            time.sleep(0.3)
            if i == fail_at:
                raise RuntimeError(f"mock failure at patch {i}")
            rds.publish(f"infer:progress:{req.inference_id}",
                        json.dumps({"patches_done": i, "patches_total": total, "current_patch": i}))
        # 8x8 网格，每格随机分配一类，相邻的同类格子合并 → 看起来像块状地物
        n, cells = 8, {}
        for gx in range(n):
            for gy in range(n):
                x0, y0 = tf * (gx * w / n, gy * h / n)            # 像素坐标 → 影像 CRS 坐标
                x1, y1 = tf * ((gx + 1) * w / n, (gy + 1) * h / n)
                cells.setdefault(random.randint(1, 7), []).append(
                    box(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)))
        features = []
        for cls, boxes in cells.items():
            merged = unary_union(boxes)
            for part in getattr(merged, "geoms", [merged]):
                features.append({"type": "Feature",
                                 "geometry": transform_geom(crs, "EPSG:4326", mapping(part)),
                                 "properties": {"class_id": cls,                    # 已经是 1..7
                                                "confidence": round(random.uniform(0.3, 0.99), 3)}})
        body = {"status": "succeeded", "error": None, "elapsed_ms": int((time.time() - t0) * 1000),
                "features": {"type": "FeatureCollection", "features": features}}
    except Exception as e:
        body = {"status": "failed", "error": str(e), "elapsed_ms": int((time.time() - t0) * 1000), "features": None}
    httpx.post(req.callback_url, json=body, headers={"X-Internal-Token": INTERNAL_TOKEN}, timeout=60)
```

### 4.6 用户管理 `routers/users.py`（契约 31–32，P2）

两个接口都要求 admin 角色。PATCH 时如果 `user_id == 当前用户` 并且 `is_active=False`，返回 422（不能停用自己）。

---

## 5. D 的模块：多边形、版本、统计

### 5.1 `services/polygon_service.py` —— **E 也要用，接口要先定下来**

```python
def list_features(db, task_id, version: int, bbox: list[float] | None = None,
                  ids: list[str] | None = None, class_ids: list[int] | None = None) -> list[dict]:
    """返回第 version 版的多边形列表，每一项是契约中的 PolygonFeature（geometry 为 GeoJSON dict）。
       GET /polygons、GET /versions/{v}、导出、报告都调用这个函数。"""
```

核心 SQL（用 `text()` 加命名参数，**不要拼字符串**）：

```sql
SELECT p.feature_id, p.class_id, p.confidence, p.source, p.valid_from, p.reason, p.modified_at,
       u.id AS uid, u.username,
       ST_AsGeoJSON(p.geometry, 7)::json AS geom,          -- 保留 7 位小数（约 1cm 精度），减小响应体积
       ROUND(fn_area_m2(p.geometry)::numeric, 2) AS area_m2
  FROM polygons p
  LEFT JOIN users u ON u.id = p.modified_by
 WHERE p.task_id = :task_id
   AND p.valid_from <= :ver AND (p.valid_to IS NULL OR p.valid_to > :ver)
   AND (CAST(:has_bbox AS boolean) IS FALSE
        OR ST_Intersects(p.geometry, ST_MakeEnvelope(:x1, :y1, :x2, :y2, 4326)))
   AND (CAST(:class_ids AS smallint[]) IS NULL OR p.class_id = ANY (CAST(:class_ids AS smallint[])))
   AND (CAST(:ids AS uuid[]) IS NULL OR p.feature_id = ANY (CAST(:ids AS uuid[])))
```

字段映射：`id = feature_id`；`version = 查询的 ver`；`updated_in_version = valid_from`；`area_mu = area_m2 / 666.6667`（保留 4 位）；`modified_by` 为 null 时返回 `null`，否则返回 `{id, username}`。

### 5.2 `routers/polygons.py`（契约 20–23）

```
GET /tasks/{id}/polygons
  task = get_task_for_view；ensure_action(task, "read_result")
  ver = query.version or task.current_version；ver 不在 1..current_version 范围内 → 404
  解析 bbox / class_ids（格式错误 → 422）
  → {"type":"FeatureCollection","task_id":…,"version":ver,"features": list_features(...)}

POST /tasks/{id}/polygons
  task = get_task_for_edit(lock=False)；ensure_action(task, "edit_polygon")
  validate_geometry(body.geometry)        # 见下
  body.class_id 不在 1..7 → 422
  ops = [{"op":"create", "class_id":…, "geometry":…, "source":"manual", "reason":…, "clip": CLIP_ENABLED}]
  ver, affected = commit(db, task.id, body.base_version, "create", body.reason, user.id, ops)
  feature = list_features(db, task.id, ver, ids=[新的 feature_id])[0]
  → 201 {"version": ver, "feature": feature, "affected_ids": affected}
  （新 feature_id 由 Python 端 uuid4() 生成后传给存储过程，这样不用再反查）

PATCH /polygons/{fid}
  先用 fid 查出当前有效行的 task_id（查不到 → 404），然后同上：get_task_for_edit + ensure_action
  op = update；class_id 和 geometry 都没传 → 422

DELETE /polygons/{fid}?base_version=&reason=
  op = delete → 200 {"version": ver, "deleted_id": fid}
```

```python
def commit(db, task_id, base_version, change_type, log, user_id, ops) -> tuple[int, list[str]]:
    try:
        row = db.execute(text("SELECT * FROM sp_commit_version(:t, :b, :c, :l, :u, CAST(:ops AS jsonb))"),
                         dict(t=task_id, b=base_version, c=change_type, l=log, u=user_id,
                              ops=json.dumps(ops))).one()
        return row.o_version, [str(x) for x in row.o_affected]
    except DBAPIError as e:
        raise map_db_error(e)

def validate_geometry(geojson: dict):
    """在 Python 端先校验一遍，比存储过程报错更友好"""
    # 1. type 只能是 Polygon 或 MultiPolygon
    # 2. g = shapely.geometry.shape(geojson)；解析异常 → 422 GEOMETRY_INVALID
    # 3. g.is_valid 为 False → 422，message 里带上 shapely.validation.explain_validity(g)
    # 4. g.area == 0 → 422
    # 5. 经度在 -180~180、纬度在 -90~90 之外 → 422（常见错误：前端把 lat/lng 写反）
```

> `CLIP_ENABLED`：P0 阶段设为 False，P1 实现并测通重叠裁剪后改成 True（放进 config）。

### 5.3 `routers/versions.py`（契约 24–26）

**版本列表**：versions 表和 reviews 表合并后返回，按 `changed_at` 倒序。

```sql
SELECT v.version, v.change_type, v.change_log, v.changed_by AS uid, u.username,
       v.changed_at, v.polygon_count, v.affected_ids
  FROM versions v LEFT JOIN users u ON u.id = v.changed_by
 WHERE v.task_id = :t
UNION ALL
SELECT r.version, r.action, r.comment, r.reviewer_id, u.username, r.created_at,
       (SELECT polygon_count FROM versions WHERE task_id = :t AND version = r.version), '{}'::uuid[]
  FROM reviews r JOIN users u ON u.id = r.reviewer_id
 WHERE r.task_id = :t
ORDER BY changed_at DESC
```

（version 0 没有对应的 versions 行，子查询得到 NULL 时返回 0。）

**指定版本**：直接调用 `list_features(ver=v)`。
**回退**：`SELECT sp_restore_version(...)`，同样用 `map_db_error` 翻译错误。

### 5.4 `routers/stats.py` + `services/stats_service.py`（契约 27）

```python
def get_stats(db, task, version=None, bbox=None, ids=None) -> dict:
    rows = db.execute(text("""
        SELECT * FROM sp_recalc_task_stats(:t, :v,
            CASE WHEN CAST(:has_bbox AS boolean) THEN ST_MakeEnvelope(:x1,:y1,:x2,:y2,4326) END,
            CAST(:ids AS uuid[]))"""), {...}).all()
    total = sum(r.area_m2 for r in rows)
    items = [dict(class_id=r.class_id, area_m2=float(r.area_m2), area_mu=float(r.area_mu),
                  polygon_count=r.polygon_count,
                  ratio=round(float(r.area_m2 / total), 4) if total else 0.0) for r in rows]
    scope = "bbox" if bbox else "ids" if ids else "task"
    return dict(task_id=str(task.id), version=..., scope=scope,
                total_area_m2=round(float(total), 2), total_area_mu=round(float(total) / 666.6667, 4),
                items=items)
```

bbox 和 ids 同时传入 → 422（契约规定三选一）。E 的报告也调用 `get_stats`。

---

## 6. E 的模块：导出、报告

### 6.1 `services/export_service.py`（契约 28）

```python
FIELDS = ["poly_id", "cls_id", "cls_name", "conf", "source", "area_m2", "area_mu", "version", "mod_by", "mod_at"]

def build_gdf(features: list[dict]) -> gpd.GeoDataFrame:
    rows = [{
        "poly_id": f["id"], "cls_id": p["class_id"], "cls_name": CLASSES[p["class_id"]][1],
        "conf": p["confidence"], "source": p["source"], "area_m2": p["area_m2"], "area_mu": p["area_mu"],
        "version": p["version"], "mod_by": (p["modified_by"] or {}).get("username"), "mod_at": p["modified_at"],
        "geometry": shape(f["geometry"]),
    } for f in features for p in [f["properties"]]]
    return gpd.GeoDataFrame(rows, columns=FIELDS + ["geometry"], crs="EPSG:4326")

def export(db, task, fmt, crs, version, bbox, ids) -> tuple[Path, str, str]:
    """返回 (文件路径, 下载文件名, media_type)"""
    features = polygon_service.list_features(db, task.id, version, bbox=bbox, ids=ids)   # ← 复用 D 的函数
    gdf = build_gdf(features)
    if crs == "EPSG:4526": gdf = gdf.to_crs(4526)
    tmp = Path(tempfile.mkdtemp(dir=f"{settings.DATA_DIR}/exports"))
    base = f"{safe_name(task.name)}_v{version}"
    if fmt == "geojson":
        path = tmp / f"{base}.geojson"; gdf.to_file(path, driver="GeoJSON")
        if path.stat().st_size > 100 * 1024 * 1024: path = zip_files([path])   # 超过 100MB 打包
    elif fmt == "shapefile":
        gdf.to_file(tmp / f"{base}.shp", driver="ESRI Shapefile", encoding="utf-8")  # 会自动生成 .cpg
        path = zip_files(tmp.glob(f"{base}.*"))
    elif fmt == "kml":
        if crs != "EPSG:4326": raise AppError(422, "VALIDATION_ERROR", "KML 仅支持 EPSG:4326")
        path = tmp / f"{base}.kml"; gdf.to_file(path, driver="KML")
    ...
```

路由：`FileResponse(path, media_type=..., headers={"Content-Disposition": content_disposition(filename)})`，返回后用 `BackgroundTask` 删除临时目录。

> ⚠️ **中文文件名**：HTTP 头只能是 ASCII，直接写 `filename="XX区调查.geojson"` 会报错或乱码。要按 RFC 5987 同时给出两个参数：
> ```python
> def content_disposition(name):
>     return f"attachment; filename=\"export{Path(name).suffix}\"; filename*=UTF-8''{quote(name)}"
> ```
> 前端优先解析 `filename*`。（契约 §4.7 已同步写明。）

**导出验收**：三种格式各导出一次，**用 QGIS 打开截图**，检查坐标位置、中文属性、坐标系是否正确。截图放进 `docs/09-testing.md`，这是 AC-08 的证据。

### 6.2 报告 `routers/reports.py` + `worker/report_task.py`（契约 29–30，P2）

报告状态**不建表**，存在 Redis 里：key 为 `report:{rid}`，值为 Report JSON，TTL 7 天；PDF 文件存在 `/data/reports/{rid}.pdf`。

```
POST /report  → rid=uuid4()；在 Redis 写入 {status: pending,…}；map_snapshot 先存成 /data/reports/{rid}_map.png；
                generate_report.delay(task_id, version, rid) → 202
GET /report/{rid}  → 读 Redis（不存在 → 404）；带 download=1 且 status 为 ready → FileResponse(pdf)
Celery generate_report: 调用 stats_service.get_stats + 读取任务、影像、审核记录 → reportlab 排版 → 更新 Redis 中的 status
```

- 中文字体：把 `NotoSansSC-Regular.ttf`（SIL OFL 许可，可以随项目分发）放到 `backend/assets/fonts/`，然后 `pdfmetrics.registerFont(TTFont("NotoSansSC", path))`。**不注册字体的话中文全部显示成方块**
- 饼图：用 matplotlib 画好存成 PNG 再插入 PDF，颜色使用契约 §2.3 的 colorMap

---

## 7. 测试（E 搭框架，每个人写自己模块的用例）

### 7.1 结构

```
tests/
├── conftest.py          # 测试库、client、三种角色的 token、造 tif 的 fixture
├── fixtures/make_tif.py
├── test_auth.py  test_tasks.py  test_images.py  test_inference.py   (A)
├── test_polygons.py  test_versions.py  test_stats.py                (D)
├── test_exports.py  test_reports.py                                 (E)
└── sql/smoke.sql                                                    (D)
```

### 7.2 关键 fixture

```python
# 测试用单独的数据库 laics_test：每个测试会话开始前执行一次建表和存储过程脚本，每个测试结束后 TRUNCATE
@pytest.fixture
def client(): return TestClient(app)

@pytest.fixture
def tokens(client):   # {"admin": "...", "surveyor": "...", "reviewer": "..."}
    ...

def make_tif(path, crs="EPSG:32650", w=2048, h=1536):
    """生成一张带坐标系的随机 RGB GeoTIFF；crs=None 时生成不带坐标系的，用来测 IMAGE_NO_CRS"""
    tf = from_origin(500000, 3400000, 0.1, 0.1)   # UTM 50N，0.1m 分辨率
    data = np.random.randint(0, 255, (3, h, w), dtype=np.uint8)
    with rasterio.open(path, "w", driver="GTiff", width=w, height=h, count=3, dtype="uint8",
                       crs=crs, transform=tf if crs else None) as dst:
        dst.write(data)
```

> 推理链路的测试不启动 Celery：设置 `task_always_eager=True`，再用 `respx` 或 monkeypatch 模拟推理服务，直接调用 `/internal/.../done` 回调。

### 7.3 必测用例（对应《课设说明》AC 和 F 编号，写进 `docs/09-testing.md`）

| 用例 | 对应 | 负责人 |
|---|---|---|
| 建任务成功 / 名称为空 / 名称重复 409 / 描述超长 422 / keyword 传 `' OR 1=1 --` 不报错且不泄露数据 | F1, AC-01/02 | A |
| 上传 tif 成功 / 上传 jpg 进入 failed 列表 / 无 CRS 的 tif → IMAGE_NO_CRS / 超过 50 张 → 400 | F2, AC-03 | A |
| 启动推理返回 202 / 非法状态返回 409 / 回调成功后状态变为 reviewing 且 current_version=1 / 回调失败后状态为 failed / 取消后回调被丢弃 | F3, AC-04/05 | A |
| surveyor 看别人的任务返回 404 / surveyor 调用 review 返回 403 | 权限 | A |
| 新增多边形版本号 +1 / base_version 过期返回 409 / 自相交几何返回 422 / 删除后旧版本快照仍能查到 / 回退后与目标版本内容一致 | F6, AC-06 | D |
| 统计面积与单个多边形 area_m2 之和一致（误差 < 0.01） / 编辑后统计随之变化 | F5, F7 | D |
| 三种格式导出成功 / KML 加 4526 返回 422 / 中文文件名下载正常 | F8, AC-08 | E |

---

## 8. 联调约定

1. **端口**：backend 8000，inference 8001，前端开发服务器 5173（Vite）/ 生产 3000（Nginx）
2. 后端每完成一个模块，就在群里发"XX 模块可联调 + commit 号"。前端把 `api/endpoints.ts` 中对应模块从 mock 切到真实接口
3. 联调时发现字段对不上：**以契约为准**，谁不符合谁改；契约本身有问题时先改契约（走组长审批），再改代码
4. 后端可以在启动时加一个开关 `SEED_DEMO=true`：自动创建 1 个已处于 reviewing 状态、带 mock 多边形的演示任务，方便前端直接调试地图页

---

## 9. 常见坑（踩过一次就记住）

| # | 坑 | 正确做法 |
|:-:|---|---|
| 1 | class_id 差 1：模型输出 0..6，数据库是 1..7 | **只在 inference 服务内部 +1**，backend 永远不做加减 |
| 2 | 在 4326 下直接 `ST_Area`，得到的是"平方度" | 一律调用 `fn_area_m2` |
| 3 | 坐标顺序：GeoJSON 是 `[lng, lat]`，Leaflet 是 `[lat, lng]` | 后端只输出 GeoJSON 顺序；Python 端校验坐标范围能发现写反的情况 |
| 4 | `ST_GeomFromGeoJSON` 结果不带 SRID，和 `geometry(MultiPolygon,4326)` 列类型不匹配 | `ST_Multi(ST_SetSRID(..., 4326))`（存储过程里已经写好） |
| 5 | Celery 任务在事务提交前投递，worker 查不到新插入的记录 | 先 `db.commit()`，再 `.delay()` |
| 6 | API 进程和 worker 进程不共享内存，在全局变量里存进度没用 | 进度只存在数据库里 |
| 7 | `await file.read()` 一次读入 200MB 文件，内存被撑爆 | 分块流式写盘 |
| 8 | Windows 上编辑的 `start.sh`、`*.sh` 是 CRLF 换行，在容器里报 `\r: command not found` | 仓库根目录加 `.gitattributes`：`*.sh text eol=lf` |
| 9 | `.env` 被提交到 git | `.gitignore` 里加上 `.env`，只提交 `.env.example` |
| 10 | 时区：数据库存 timestamptz，Python 端用了 naive datetime | 统一用 `datetime.now(timezone.utc)`，输出 ISO 8601 时带时区 |
| 11 | 照抄 droneseg 代码（它没有 LICENSE） | 只看思路，自己写；注释中注明"参考 DroneSeg 的 XX 思路" |

---

## 10. 需要组长拍板的改动（汇总）

| # | 改动 | 原因 | 不改的代价 |
|:-:|---|---|---|
| Q1 | polygons 表改用"有效区间"模型（feature_id + valid_from/valid_to） | 契约要求多边形 id 跨版本稳定；快照模式每改一次要复制全部行 | 撤销栈和版本对比做不了，或者数据量暴涨 |
| Q2 | 新增 `reviews` 表（第 7 张表） | 审核不改变版本号，写进 versions 表会违反 UNIQUE(task_id, version) | 只能在 tasks 表上加 last_review_* 字段，不保留审核历史 |
| Q3 | inferences 表新增 task_id、batch_id 两列 | 多次推理时进度接口需要区分"最新一批" | 进度会混入历史记录 |
| Q4 | `sp_commit_version` 从 PROCEDURE 改为 FUNCTION | 调用方需要拿到新版本号 | 需要额外再查一次 |
| Q5 | 面积统一走 `fn_area_m2`，并且核实 4526 是否适用于测区 | 测区远离 114°E 时误差接近 1% | 可能达不到 F5"面积精度 ±1%"的要求 |
| Q6 | 报告状态存 Redis，不建表 | 少一张表，P2 功能不值得改表结构 | — |

---

## 变更记录

| 版本 | 日期 | 修改人 | 内容 |
|---|---|---|---|
| v1.0 | 2026-12-06 | C（前端/算法） | 初稿 |
