package com.lailcs.web;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import com.lailcs.dto.NotificationDtos.NotificationOut;
import com.lailcs.security.JwtService;
import com.lailcs.service.NotificationService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * 通知 WebSocket（[扩展] 契约 §4.9）：/api/v1/ws/notifications?token=…
 *
 * <p>与任务进度通道同一套"每秒查库、变了才推"的做法；长连接保持打开，
 * 推送 {unread, items}（items 为最近未读列表），由前端决定弹 toast / 更新铃铛。
 */
@Component
public class NotificationWebSocketHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(NotificationWebSocketHandler.class);

    private final JwtService jwt;
    private final NotificationService notifications;
    private final ObjectMapper json;
    private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(1);
    private final Map<String, ScheduledFuture<?>> jobs = new ConcurrentHashMap<>();

    public NotificationWebSocketHandler(JwtService jwt, NotificationService notifications,
                                        ObjectMapper json) {
        this.jwt = jwt;
        this.notifications = notifications;
        this.json = json;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        UUID userId;
        try {
            userId = userIdOf(session);
        } catch (RuntimeException e) {
            closeQuietly(session, new CloseStatus(4401, "未登录或令牌无效"));
            return;
        }
        if (userId == null) {
            closeQuietly(session, new CloseStatus(4401, "未登录或令牌无效"));
            return;
        }

        final String key = session.getId();
        ScheduledFuture<?> job = scheduler.scheduleAtFixedRate(() -> {
            try {
                long unread = notifications.unreadCount(userId);
                List<NotificationOut> items = notifications.recentUnread(userId, 5);
                String payload = json.writeValueAsString(Map.of("unread", unread, "items", items));
                TextMessage last = (TextMessage) session.getAttributes().get("last");
                if (last == null || !last.getPayload().equals(payload)) {
                    session.getAttributes().put("last", new TextMessage(payload));
                    if (session.isOpen()) {
                        session.sendMessage(new TextMessage(payload));
                    }
                }
            } catch (Exception e) {
                // 单轮失败不关连接，下一轮再试
                log.debug("推送通知失败 user={}: {}", userId, e.toString());
            }
        }, 0, 1, TimeUnit.SECONDS);
        jobs.put(key, job);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        ScheduledFuture<?> job = jobs.remove(session.getId());
        if (job != null) {
            job.cancel(true);
        }
    }

    private void closeQuietly(WebSocketSession session, CloseStatus status) {
        try {
            if (session.isOpen()) {
                session.close(status);
            }
        } catch (Exception ignored) {
            // 已断开
        }
    }

    private UUID userIdOf(WebSocketSession session) {
        URI uri = session.getUri();
        if (uri == null) {
            return null;
        }
        String token = queryParam(uri, "token");
        if (token == null || token.isBlank()) {
            throw ApiException.authTokenInvalid("缺少 token");
        }
        var claims = jwt.parse(token, JwtService.TYPE_ACCESS);
        return UUID.fromString(claims.getSubject());
    }

    private static String queryParam(URI uri, String name) {
        if (uri == null || uri.getQuery() == null) {
            return null;
        }
        for (String pair : uri.getQuery().split("&")) {
            String[] kv = pair.split("=", 2);
            if (kv.length == 2 && kv[0].equals(name)) {
                return URLDecoder.decode(kv[1], StandardCharsets.UTF_8);
            }
        }
        return null;
    }
}
