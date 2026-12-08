-- 基期质量门（自检）增量脚本（幂等，DbInitializer 每次启动执行）
--
-- 为什么单独开一列 source 而不是"手工问题表 + 自检问题表"：
-- 自检结果和人工问题都需要走同一套状态机（open -> fixed -> resolved / cancelled），
-- 分表会让"任务共几条待处理"变成两次查询、两处口径；用 source 区分，则只多一个过滤条件，
-- 而且"系统自检"条目可以默认不计入阻断数（blocking=false 由服务层保证）。
BEGIN;

ALTER TABLE review_issues ADD COLUMN IF NOT EXISTS source varchar(16) NOT NULL DEFAULT 'manual';
ALTER TABLE review_issues ADD COLUMN IF NOT EXISTS severity varchar(8) NOT NULL DEFAULT 'warning';
ALTER TABLE review_issues ADD COLUMN IF NOT EXISTS rule_code varchar(40);

CREATE INDEX IF NOT EXISTS idx_review_issues_source ON review_issues(task_id, source);

COMMENT ON COLUMN review_issues.source IS '来源：manual=人工提出，quality_gate=基期自检规则自动生成';
COMMENT ON COLUMN review_issues.severity IS '严重度：info/warning/severe（人工问题默认 warning）';
COMMENT ON COLUMN review_issues.rule_code IS '自检规则编号（如 class_share_high / dominant_polygon），人工问题为 NULL';

COMMIT;
