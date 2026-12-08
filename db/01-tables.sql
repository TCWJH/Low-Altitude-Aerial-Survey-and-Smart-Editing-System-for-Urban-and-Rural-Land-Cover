-- LAI-LCS v1.0 表结构（对齐 docs/00-backend-guide.md §3.1）
-- 与课设说明 §5 的 6 张表相比的改动：
--   1) inferences 增加 task_id / batch_id / model / tta / current_patch / result_path
--   2) polygons 采用"有效区间"版本化模型：id 为行主键，feature_id 为跨版本稳定 ID
--   3) 新增 reviews 表（提交/通过/驳回不改变数据版本号，不能写进 versions）
--   4) 面积计算收敛到 fn_area_m2()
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
    name            varchar(50)  NOT NULL,             -- 唯一性只对未删除任务生效，见 db/09-hardening.sql
    description     varchar(500),
    assignee        varchar(50),                       -- 显示名缓存，真身是 assignee_id（09 里加的外键）
    assignee_id     uuid REFERENCES users(id),
    deadline        date,
    status          varchar(16)  NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','uploading','inferring','reviewing','done','failed')),
    owner_id        uuid NOT NULL REFERENCES users(id),
    current_version int  NOT NULL DEFAULT 0,
    bbox            geometry(Polygon, 4326),           -- 所有影像 bbox 的并集外接矩形
    deleted_at      timestamptz,                       -- 软删除：进回收站，30 天后物理清理
    deleted_by      uuid REFERENCES users(id),
    delete_reason   varchar(200),
    archived_at     timestamptz,                       -- 审核通过后只归档不删除
    archived_by     uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_tasks_name_active ON tasks(name) WHERE deleted_at IS NULL;
CREATE INDEX idx_tasks_owner  ON tasks(owner_id);
CREATE INDEX idx_tasks_assignee ON tasks(assignee_id);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_tasks_bbox   ON tasks USING GIST (bbox);
CREATE INDEX idx_tasks_deleted ON tasks(deleted_at) WHERE deleted_at IS NOT NULL;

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
    sha256        char(64),                            -- 内容指纹：同一任务内重复上传会被拦下
    mean_luma     double precision,                    -- 可见波段平均亮度（0..1），双期变化可比性判断用
    harmonized_at timestamptz,                         -- 像素级辐射归一化完成时间（NULL = 原图）
    radiometry_method varchar(32),                     -- histogram_match / linear_gain_offset
    radiometry_reference uuid,                         -- 作为亮度参考的任务
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_images_task ON images(task_id);
CREATE INDEX idx_images_bbox ON images USING GIST (bbox);
CREATE UNIQUE INDEX uq_images_task_sha ON images(task_id, sha256) WHERE sha256 IS NOT NULL;

-- 每次点"开始分析"生成一个 batch_id，进度接口只统计最新一批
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
CREATE INDEX idx_inferences_image ON inferences(image_id);

-- 多边形版本化："有效区间"模型（替代"每个版本存一份完整快照"）
--   feature_id：稳定 ID，同一地块跨版本不变（契约要求的 id 就是它）
--   [valid_from, valid_to)：这一行在哪些版本中有效；valid_to 为 NULL 表示到当前版本仍有效
--   第 v 版的快照 = valid_from <= v AND (valid_to IS NULL OR valid_to > v)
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
CREATE INDEX idx_polygons_task_ver ON polygons(task_id, valid_from, valid_to);
CREATE INDEX idx_polygons_geom     ON polygons USING GIST (geometry);
CREATE INDEX idx_polygons_class    ON polygons(class_id);
CREATE UNIQUE INDEX uq_polygons_current ON polygons(feature_id) WHERE valid_to IS NULL;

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
CREATE INDEX idx_versions_task ON versions(task_id, version DESC);

-- 提交、通过、驳回不改变数据版本号；写进 versions 会违反 UNIQUE(task_id, version)，所以单独建表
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

-- 面积计算收敛到一个函数里，属性卡、统计、导出、报告全部调用它，保证数值一致。
--
-- 为什么不用 ST_Area(ST_Transform(g,4526))：4526 是 CGCS2000 3° 带高斯投影（中央经线 114°E），
-- 离中央经线越远面积偏差越大。同样的 0.01°×0.01° 方块实测（与椭球面积对比）：
--   114°E 30.5°N  0.00%   120°E 30°N  +0.83%   100°E 25°N  +5.08%   87.6°E 43.8°N  +11.52%
-- 即测区不在 114°E 附近时面积会系统性偏大，统计结果不可用，所以改成椭球面积（WGS84 geography）。
-- 若确实需要平面投影面积（例如与某份 4526 成果对齐），单独调 fn_area_m2_projected()。
CREATE OR REPLACE FUNCTION fn_area_m2(g geometry) RETURNS double precision
LANGUAGE sql IMMUTABLE AS $$
    SELECT ST_Area(g::geography)::double precision;
$$;

CREATE OR REPLACE FUNCTION fn_area_m2_projected(g geometry) RETURNS double precision
LANGUAGE sql IMMUTABLE AS $$
    SELECT ST_Area(ST_Transform(g, 4526));
$$;
