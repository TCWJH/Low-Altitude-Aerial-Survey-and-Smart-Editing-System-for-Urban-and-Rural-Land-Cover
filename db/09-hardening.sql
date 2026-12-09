-- 09-hardening.sql —— 工程加固：任务软删除/归档、指派外键化、影像去重、审计日志
--
-- 与 03~08 一样是“幂等增量”：DbInitializer 每次启动都会执行一遍（见 app/auto-init-db），
-- 所以这里的每一句都必须能在已有库上重复执行。
--
-- 为什么要这一层：
--   1) 原来 tasks 是硬删除（FK 全 CASCADE），审核通过的成果删了就再也找不回来；
--   2) 原来 tasks.assignee 是 varchar，用户改名/停用后指派关系就悬空了；
--   3) 原来同一景影像可以重复上传，面积会被算两遍；
--   4) 原来除 versions 之外没有任何操作留痕，审计无据可查。

BEGIN;

-- ---------------------------------------------------------------- 1) 软删除
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_at    timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_by    uuid REFERENCES users(id);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS delete_reason varchar(200);
-- 审核通过后不允许删除，只允许“归档”（冻结成果，不再进入默认列表）
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS archived_at   timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS archived_by   uuid REFERENCES users(id);

-- 任务名唯一性只对“未删除”的任务生效：否则回收站里的任务会永久占用名字
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_name_key;
-- 注意：09 现在每次启动都会重放（见 DbInitializer），所以这里必须幂等：
-- 不要再 DROP + CREATE，否则每次重启都重建一遍唯一索引（锁表 + 留出唯一性空窗）。
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_name_active ON tasks(name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_deleted  ON tasks(deleted_at)  WHERE deleted_at  IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_archived ON tasks(archived_at) WHERE archived_at IS NOT NULL;

-- ------------------------------------------------------- 2) 指派改为用户外键
-- assignee 列保留为“显示名缓存”，真身是 assignee_id；由下面的触发器保证两者一致。
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assignee_id uuid REFERENCES users(id);

UPDATE tasks t
   SET assignee_id = u.id
  FROM users u
 WHERE t.assignee_id IS NULL
   AND t.assignee IS NOT NULL
   AND u.username = t.assignee;

UPDATE tasks t
   SET assignee = u.username
  FROM users u
 WHERE t.assignee_id = u.id
   AND t.assignee IS DISTINCT FROM u.username;

CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);

CREATE OR REPLACE FUNCTION fn_sync_task_assignee_name() RETURNS trigger AS $$
BEGIN
    -- 用户改名后，把指向他的任务显示名同步过去（assignee_id 才是外键真身）
    UPDATE tasks SET assignee = NEW.username WHERE assignee_id = NEW.id;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_username_sync ON users;
CREATE TRIGGER trg_users_username_sync
    AFTER UPDATE OF username ON users
    FOR EACH ROW EXECUTE FUNCTION fn_sync_task_assignee_name();

-- ------------------------------------------------------------------ 3) 去重
ALTER TABLE images ADD COLUMN IF NOT EXISTS sha256 char(64);
CREATE UNIQUE INDEX IF NOT EXISTS uq_images_task_sha ON images(task_id, sha256) WHERE sha256 IS NOT NULL;

-- -------------------------------------------------------------- 4) 审计日志
CREATE TABLE IF NOT EXISTS audit_logs (
    id             bigserial PRIMARY KEY,
    at             timestamptz NOT NULL DEFAULT now(),
    actor_id       uuid REFERENCES users(id),
    actor_username varchar(32),
    action         varchar(64) NOT NULL,      -- 例：task.delete / task.restore / polygon.create / export.download
    target_type    varchar(32),               -- task / image / polygon / user / report
    target_id      uuid,
    status         int,                       -- HTTP 状态码，便于定位“被拒绝的越权尝试”
    ip             varchar(64),
    request_id     varchar(64),
    detail         jsonb                      -- 变更摘要（before/after、删除原因等）
);
CREATE INDEX IF NOT EXISTS idx_audit_at     ON audit_logs(at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor  ON audit_logs(actor_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_logs(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action, at DESC);

COMMIT;
