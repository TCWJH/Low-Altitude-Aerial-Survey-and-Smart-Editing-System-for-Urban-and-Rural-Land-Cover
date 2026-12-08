-- 图斑级审核问题（幂等增量脚本，DbInitializer 每次启动执行）
-- 状态机：open(待整改) -> fixed(待复核) -> resolved(已解决)；审核员可退回(fixed->open)或取消(->cancelled)。
-- 阻断问题（blocking）未全部解决时，任务不能通过审核。
CREATE TABLE IF NOT EXISTS review_issues (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id       uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    feature_id    uuid,                            -- 锚定图斑（可为空：在地图空白处提问）
    anchor        geometry(Point, 4326) NOT NULL,  -- 定位点（提问时点击的位置）
    version       int NOT NULL,                    -- 提出问题时任务的版本号
    category      varchar(16) NOT NULL
                  CHECK (category IN ('wrong_class','boundary','missing','extra','other')),
    comment       varchar(500) NOT NULL,
    status        varchar(16) NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','fixed','resolved','cancelled')),
    blocking      boolean NOT NULL DEFAULT true,   -- 是否阻断审核通过
    fix_note      varchar(500),                    -- 调查员的处理说明
    fixed_version int,                             -- 整改后送复核时的任务版本
    raised_by     uuid NOT NULL REFERENCES users(id),
    raised_at     timestamptz NOT NULL DEFAULT now(),
    fixed_by      uuid REFERENCES users(id),
    fixed_at      timestamptz,
    resolved_by   uuid REFERENCES users(id),
    resolved_at   timestamptz
);
CREATE INDEX IF NOT EXISTS idx_review_issues_task ON review_issues(task_id, status);
CREATE INDEX IF NOT EXISTS idx_review_issues_anchor ON review_issues USING GIST (anchor);
