-- 站内通知（幂等增量脚本，DbInitializer 每次启动执行）
-- 用途：任务分配、审核结论推送给对应用户；前端经 /api/v1/ws/notifications 长连接收取。
CREATE TABLE IF NOT EXISTS notifications (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id    uuid REFERENCES tasks(id) ON DELETE CASCADE,
    type       varchar(16) NOT NULL CHECK (type IN ('assign', 'approve', 'reject')),
    message    varchar(500) NOT NULL,
    is_read    boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
