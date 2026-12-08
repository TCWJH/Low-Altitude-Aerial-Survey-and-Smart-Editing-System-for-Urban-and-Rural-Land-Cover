package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.web.server.LocalServerPort;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * WebSocket 进度通道（契约 §4.4）：连上后每次变化推完整 Progress，终态推最后一条并关闭。
 * 这里验证握手鉴权、首个 payload 的字段形状与"未推理时 status=null,percent=0"，
 * 以及 surveyor 越权访问别人任务被 4404 关闭。
 */
class ProgressWsIT extends IntegrationTestBase {

    @LocalServerPort
    int port;

    /** 收集服务端下发的文本帧与关闭码。 */
    private static final class Collector implements WebSocket.Listener {
        final CompletableFuture<String> first = new CompletableFuture<>();
        final CompletableFuture<Integer> closed = new CompletableFuture<>();
        final StringBuilder buf = new StringBuilder();
        final AtomicInteger frames = new AtomicInteger();

        @Override
        public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
            buf.append(data);
            if (last) {
                frames.incrementAndGet();
                first.complete(buf.toString());
                buf.setLength(0);
            }
            ws.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket ws, int code, String reason) {
            closed.complete(code);
            return null;
        }

        @Override
        public void onError(WebSocket ws, Throwable error) {
            first.completeExceptionally(error);
            closed.complete(-1);
        }
    }

    private Collector connect(String path) {
        Collector c = new Collector();
        HttpClient.newHttpClient()
                .newWebSocketBuilder()
                .buildAsync(URI.create("ws://localhost:" + port + path), c)
                .join();
        return c;
    }

    @Test
    @DisplayName("连上即收到完整 Progress：字段齐全、未推理时 status=null 且 percent=0")
    void pushesProgress() throws Exception {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "WS 进度");

        Collector c = connect("/api/v1/ws/tasks/" + taskId + "/progress?token=" + token);
        String payload = c.first.get(10, TimeUnit.SECONDS);
        JsonNode progress = parse(payload);

        assertEquals(taskId, progress.path("task_id").asText());
        assertTrue(progress.has("percent"), payload);
        assertEquals(0, progress.path("percent").asInt(), payload);
        assertTrue(progress.path("status").isNull(), "从未推理时 status 必须是 null：" + payload);
        assertEquals(0, progress.path("patches_total").asInt(), payload);
        assertEquals(0, progress.path("patches_done").asInt(), payload);
        assertTrue(progress.has("images"), payload);
        assertTrue(progress.has("eta_seconds"), payload);
        assertTrue(progress.has("current_image_id"), payload);
    }

    @Test
    @DisplayName("token 缺失 → 握手失败或立即关闭")
    void rejectsWithoutToken() throws Exception {
        String token = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(token, "WS 无 token");
        try {
            Collector c = connect("/api/v1/ws/tasks/" + taskId + "/progress");
            int code = c.closed.get(10, TimeUnit.SECONDS);
            assertEquals(4401, code, "缺少 token 应关闭为 4401");
        } catch (Exception handshakeFailed) {
            // 握手阶段直接 401 也接受（Spring 的 handshake 拦截器行为可能因配置而异）
        }
    }

    @Test
    @DisplayName("surveyor 订阅别人的任务 → 4404 关闭（不暴露任务存在）")
    void surveyorCannotWatchOthers() throws Exception {
        String admin = login(ADMIN, ADMIN_PWD);
        String taskId = createTask(admin, "别人的任务");
        String other = login(SURVEYOR, PWD);

        Collector c = connect("/api/v1/ws/tasks/" + taskId + "/progress?token=" + other);
        assertEquals(4404, c.closed.get(10, TimeUnit.SECONDS));
    }
}
