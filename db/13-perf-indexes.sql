-- 13-perf-indexes.sql
-- 审计发现的两个"查询形态与索引不匹配"补齐；全部幂等，可每次启动重放。
BEGIN;

-- 1) 地图/版本列表的热路径是"某任务当前版本"（valid_to IS NULL），
--    已有 (task_id, valid_from, valid_to) 只能命中前半段，再逐行过滤 valid_to。
CREATE INDEX IF NOT EXISTS idx_polygons_current
    ON polygons (task_id)
    WHERE valid_to IS NULL;

-- 2) 审计日志按操作人筛选用的是 actor_username（不是 actor_id），
--    原 idx_audit_actor(actor_id, at DESC) 帮不上忙。
CREATE INDEX IF NOT EXISTS idx_audit_actor_username
    ON audit_logs (actor_username, at DESC);

-- 3) 审计的动作筛选是前缀匹配（action LIKE 'tasks.%'），btree 默认排序规则用不上；
--    text_pattern_ops 专门服务前缀 LIKE。
CREATE INDEX IF NOT EXISTS idx_audit_action_prefix
    ON audit_logs (action text_pattern_ops);

COMMIT;
