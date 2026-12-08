package com.lailcs.web;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.StatsDtos.ProgressOut;
import com.lailcs.repo.TaskRepository;
import com.lailcs.repo.UserRepository;
import com.lailcs.security.JwtService;
import com.lailcs.service.InferenceService;
import com.lailcs.service.TaskService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.net.URI;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * 进度 WebSocket（契约 §4.4）：/api/v1/ws/tasks/{taskId}/progress?token=…
 *
 * <p>实现方式就是每秒查一次库，变了才推——不做 Redis 订阅转发。理由写在
 * 后端指南 L811：后端已经在写 patches_done，再转发一次只是多一个可能不一致的副本；
 * 一秒一次查询对一个任务来说是零成本。
 *
 * <p>终态（succeeded / failed / cancelled）推完最后一条就关闭连接，
 * 前端不需要自己判断"要不要断开"。
 */
@Component
public class TaskProgressWebSocketHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(TaskProgressWebSocketHandler.class);

    private final JwtService jwt;
    private final UserRepository users;
    private final TaskRepository tasks;
    private final InferenceService inference;
    private final AppProperties props;
    private final ObjectMapper json;
    private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(2);
    private final Map<String, ScheduledFuture<?>> jobs = new ConcurrentHashMap<>();

    public TaskProgressWebSocketHandler(JwtService jwt, UserRepository users, TaskRepository tasks,
                                        InferenceService inference, AppProperties props, ObjectMapper json) {
        this.jwt = jwt;
        this.users = users;
        this.tasks = tasks;
        this.inference = inference;
        this.props = props;
        this.json = json;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws Exception {
        UUID taskId;
        UUID userId;
        try {
            taskId = taskIdOf(session);
            userId = userIdOf(session);
        } catch (RuntimeException e) {
            // 未登录/令牌过期：必须自己关成 4401，否则异常冒到容器只会得到 1011（内部错误），
            // 前端无法区分"该重新登录"和"服务端崩了"。
            session.close(new CloseStatus(4401, "未登录或令牌无效"));
            return;
        }
        if (taskId == null || userId == null) {
            session.close(new CloseStatus(4401, "未登录或令牌无效"));
            return;
        }
        var user = users.findById(userId).orElse(null);
        TaskRow task = tasks.findById(taskId).orElse(null);
        if (user == null || !user.active() || task == null) {
            session.close(new CloseStatus(4404, "任务不存在"));
            return;
        }
        if ("surveyor".equals(user.role()) && !TaskService.isParticipant(task, userId, user.username())) {
            session.close(new CloseStatus(4404, "任务不存在"));
            return;
        }

        final String key = session.getId();
        ScheduledFuture<?> job = scheduler.scheduleAtFixedRate(() -> {
            try {
                TaskRow current = tasks.findById(taskId).orElse(null);
                if (current == null || ("surveyor".equals(user.role())
                        && !TaskService.isParticipant(current, userId, user.username()))) {
                    close(session, new CloseStatus(4404, "任务不存在"));
                    return;
                }
                ProgressOut progress = inference.progress(current);
                String payload = json.writeValueAsString(progress);
                TextMessage last = (TextMessage) session.getAttributes().get("last");
                if (last == null || !last.getPayload().equals(payload)) {
                    session.getAttributes().put("last", new TextMessage(payload));
                    if (session.isOpen()) {
                        session.sendMessage(new TextMessage(payload));
                    }
                }
                if (isTerminal(progress.status())) {
                    close(session, CloseStatus.NORMAL);
                }
            } catch (Exception e) {
                log.warn("推送进度失败 task={}: {}", taskId, e.toString());
                close(session, CloseStatus.SERVER_ERROR);
            }
        }, 0, 1, TimeUnit.SECONDS);
        jobs.put(key, job);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        cancel(session.getId());
    }

    private void close(WebSocketSession session, CloseStatus status) {
        cancel(session.getId());
        try {
            if (session.isOpen()) {
                session.close(status);
            }
        } catch (Exception ignored) {
            // 已经断开
        }
    }

    private void cancel(String id) {
        ScheduledFuture<?> job = jobs.remove(id);
        if (job != null) {
            job.cancel(true);
        }
    }

    private static boolean isTerminal(String status) {
        return "succeeded".equals(status) || "failed".equals(status) || "cancelled".equals(status);
    }

    private UUID taskIdOf(WebSocketSession session) {
        URI uri = session.getUri();
        if (uri == null) {
            return null;
        }
        String path = uri.getPath();
        // /api/v1/ws/tasks/{taskId}/progress
        String[] parts = path.split("/");
        for (int i = 0; i < parts.length - 2; i++) {
            if ("tasks".equals(parts[i]) && "progress".equals(parts[i + 2])) {
                try {
                    return UUID.fromString(parts[i + 1]);
                } catch (IllegalArgumentException e) {
                    return null;
                }
            }
        }
        return null;
    }

    private UUID userIdOf(WebSocketSession session) {
        String token = queryParam(session.getUri(), "token");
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
                return java.net.URLDecoder.decode(kv[1], java.nio.charset.StandardCharsets.UTF_8);
            }
        }
        return null;
    }
}
