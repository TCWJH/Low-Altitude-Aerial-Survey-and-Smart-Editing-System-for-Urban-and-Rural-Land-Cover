package com.lailcs.service;

import com.lailcs.domain.Rows.NotificationRow;
import com.lailcs.dto.NotificationDtos.NotificationOut;
import com.lailcs.repo.NotificationRepository;
import com.lailcs.security.AuthPrincipal;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.UUID;

/**
 * 站内通知：任务分配与审核结论。
 *
 * <p>写侧由 {@link TaskService} 调用 {@link #notify}；读侧是收件箱接口与
 * /api/v1/ws/notifications 长连接（轮询 unread，与任务进度通道同一套做法）。
 */
@Service
public class NotificationService {

    private static final int INBOX_LIMIT = 50;

    private final NotificationRepository notifications;

    public NotificationService(NotificationRepository notifications) {
        this.notifications = notifications;
    }

    /** 发一条通知；userId 为空时不发（例如任务未分配）。 */
    public void notify(UUID userId, UUID taskId, String type, String message) {
        if (userId == null) {
            return;
        }
        notifications.insert(userId, taskId, type, message);
    }

    public List<NotificationOut> inbox(AuthPrincipal principal) {
        return notifications.recent(principal.id(), INBOX_LIMIT).stream().map(this::toOut).toList();
    }

    public long unreadCount(UUID userId) {
        return notifications.unreadCount(userId);
    }

    /** WebSocket 首屏与变化推送用：最近几条未读。 */
    public List<NotificationOut> recentUnread(UUID userId, int limit) {
        return notifications.recentUnread(userId, limit).stream().map(this::toOut).toList();
    }

    public void markRead(AuthPrincipal principal, UUID id) {
        notifications.markRead(id, principal.id());
    }

    public void markAllRead(AuthPrincipal principal) {
        notifications.markAllRead(principal.id());
    }

    private NotificationOut toOut(NotificationRow n) {
        return new NotificationOut(n.id(), n.taskId(), n.type(), n.message(), n.read(), n.createdAt());
    }
}
