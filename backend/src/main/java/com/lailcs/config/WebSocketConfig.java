package com.lailcs.config;

import com.lailcs.web.NotificationWebSocketHandler;
import com.lailcs.web.TaskProgressWebSocketHandler;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

/**
 * WebSocket 注册两条：
 * - /api/v1/ws/tasks/{taskId}/progress —— 任务推理进度
 * - /api/v1/ws/notifications —— 站内通知（[扩展] 契约 §4.9）
 *
 * <p>路径里的 taskId 由 handler 从 session URI 解析（Spring 的
 * {@code addHandler} 不支持路径变量，这里用 * 通配再自己解析）。
 */
@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    private final TaskProgressWebSocketHandler progress;
    private final NotificationWebSocketHandler notifications;

    public WebSocketConfig(TaskProgressWebSocketHandler progress,
                           NotificationWebSocketHandler notifications) {
        this.progress = progress;
        this.notifications = notifications;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(progress, "/api/v1/ws/tasks/*/progress")
                .setAllowedOriginPatterns("*");
        registry.addHandler(notifications, "/api/v1/ws/notifications")
                .setAllowedOriginPatterns("*");
    }
}
