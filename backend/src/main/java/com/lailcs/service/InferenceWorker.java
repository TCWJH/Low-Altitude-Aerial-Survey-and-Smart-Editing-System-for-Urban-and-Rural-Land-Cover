package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.InferenceRow;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.repo.ImageRepository;
import com.lailcs.repo.InferenceRepository;
import com.lailcs.repo.TaskRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.RedisConnection;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/**
 * 推理 worker（B2 平台层）：从 Redis 队列取批次，逐张影像调用 inference 服务。
 *
 * <p>为什么进度要走 Redis pubsub 而不是轮询 HTTP：inference 每处理完一个 patch 就
 * publish 一条，worker 只是把它落到 inferences.patches_done；这条路径不能有
 * HTTP 往返，否则 4 个 patch 也要 4 次请求。
 *
 * <p>只有全部影像成功才写版本（change_type=ai_infer）——分批写会产生一堆中间版本，
 * 前端版本列表会变成噪音。
 */
@Component
@ConditionalOnProperty(name = "app.worker.enabled", havingValue = "true")
public class InferenceWorker {

    private static final Logger log = LoggerFactory.getLogger(InferenceWorker.class);

    private final StringRedisTemplate redis;
    private final RedisConnectionFactory connections;
    private final ImageRepository images;
    private final InferenceRepository inferences;
    private final TaskRepository tasks;
    private final InferenceService inferenceService;
    private final AppProperties props;
    private final ObjectMapper json;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10)).build();

    public InferenceWorker(StringRedisTemplate redis, RedisConnectionFactory connections,
                           ImageRepository images, InferenceRepository inferences, TaskRepository tasks,
                           InferenceService inferenceService, AppProperties props, ObjectMapper json) {
        this.redis = redis;
        this.connections = connections;
        this.images = images;
        this.inferences = inferences;
        this.tasks = tasks;
        this.inferenceService = inferenceService;
        this.props = props;
        this.json = json;
    }

    /**
     * 每 2 秒尝试取一条批次。
     *
     * <p>这里刻意用**非阻塞** rightPop：Lettuce 上带超时的 rightPop 会发 BLPOP，
     * 客户端命令超时（默认 5s 量级）会先炸成 QueryTimeoutException，队列永远读不到。
     * 非阻塞版空转成本可忽略（一次 RTT），课设规模完全够。
     */
    @Scheduled(fixedDelay = 2000)
    public void poll() {
        String message;
        try {
            message = redis.opsForList().rightPop(InferenceService.QUEUE_KEY);
        } catch (Exception e) {
            log.warn("读取推理队列失败: {}", e.toString());
            return;
        }
        if (message == null) {
            return;
        }
        String[] parts = message.split(":");
        if (parts.length != 2) {
            log.warn("无法解析队列消息: {}", message);
            return;
        }
        UUID taskId;
        UUID batchId;
        try {
            taskId = UUID.fromString(parts[0]);
            batchId = UUID.fromString(parts[1]);
        } catch (IllegalArgumentException e) {
            log.warn("无法解析推理批次标识: {}", message);
            return;
        }
        try {
            runBatch(taskId, batchId);
        } catch (Exception e) {
            log.error("批次执行失败 {}: {}", message, e.toString(), e);
            inferenceService.failBatchIfActive(taskId, batchId, "处理推理批次失败");
        }
    }

    void runBatch(UUID taskId, UUID batchId) throws Exception {
        TaskRow task = tasks.findById(taskId).orElse(null);
        if (task == null || !"inferring".equals(task.status())) {
            log.info("任务 {} 已不在分析中，丢弃批次 {}", taskId, batchId);
            return;
        }
        List<InferenceRow> batch = inferences.listByBatch(taskId, batchId);
        for (InferenceRow row : batch) {
            if (!"queued".equals(row.status())) {
                continue;
            }
            if (!inferences.markRunning(row.id())) return;
            boolean ok = runOne(row);
            if (!ok) {
                inferenceService.failBatchIfActive(taskId, batchId, "本批影像未全部完成");
                return;
            }
        }
        Integer version = inferenceService.commitResults(taskId, batchId, "AI 推理");
        if (version != null) log.info("批次 {} 完成，写入版本 v{}", batchId, version);
    }

    /** 单张影像：订阅进度 → POST /infer → 等终态。返回是否成功。 */
    private boolean runOne(InferenceRow row) {
        String channel = InferenceService.PROGRESS_CHANNEL + row.id();
        RedisConnection connection = connections.getConnection();
        Thread subscriber = new Thread(() -> {
            try {
                connection.subscribe((Message message, byte[] pattern) -> {
                    try {
                        JsonNode node = json.readTree(new String(message.getBody(), StandardCharsets.UTF_8));
                        int done = node.path("patches_done").asInt(0);
                        Integer current = node.hasNonNull("current_patch") ? node.path("current_patch").asInt() : null;
                        inferences.updateProgress(row.id(), done, current);
                    } catch (Exception ignored) {
                        // 单条进度坏掉不影响整批
                    }
                }, channel.getBytes(StandardCharsets.UTF_8));
            } catch (Exception e) {
                log.warn("订阅进度失败 {}: {}", channel, e.toString());
            }
        }, "sub-" + row.id());
        subscriber.setDaemon(true);
        subscriber.start();

        try {
            ObjectNode body = json.createObjectNode();
            body.put("inference_id", row.id().toString());
            body.put("image_path", imagePathOf(row));
            body.put("model", row.model() == null ? props.getDefaultModel() : row.model());
            body.put("tta", row.tta());
            body.put("callback_url", props.getBackendInternalUrl() + "/internal/infer/" + row.id() + "/done");

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(props.getInferenceUrl() + "/infer"))
                    .timeout(Duration.ofSeconds(30))
                    .header("Content-Type", "application/json")
                    .header("X-Internal-Token", props.getInternalToken())
                    .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8))
                    .build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() >= 300) {
                inferences.markFailed(row.id(), "inference 返回 " + response.statusCode() + ": " + response.body());
                return false;
            }
            // 进度消息在 HTTP 请求返回后仍会到达，终态前保持订阅。
            return waitForResult(row);
        } catch (Exception e) {
            inferences.markFailed(row.id(), "调用推理服务失败：" + e.getMessage());
            return false;
        } finally {
            try {
                connection.close();
            } catch (Exception ignored) {
                // 忽略
            }
        }

    }

    private boolean waitForResult(InferenceRow row) throws InterruptedException {
        OffsetDateTime deadline = OffsetDateTime.now().plusSeconds(props.getInferTimeoutSeconds());
        while (OffsetDateTime.now().isBefore(deadline)) {
            InferenceRow latest = inferences.findById(row.id()).orElseThrow();
            String status = latest.status();
            if ("succeeded".equals(status)) {
                return true;
            }
            if ("failed".equals(status) || "cancelled".equals(status)) {
                log.warn("推理 {} 结束于 {}", row.id(), status);
                return false;
            }
            Thread.sleep(1000);
        }
        inferences.markFailed(row.id(), "推理超时（" + props.getInferTimeoutSeconds() + " 秒）");
        return false;
    }

    private String imagePathOf(InferenceRow row) {
        // images 表里存的就是容器内绝对路径（/data/uploads/{taskId}/{filename}）
        return images.findById(row.imageId())
                .map(com.lailcs.domain.Rows.ImageRow::filePath)
                .orElseThrow(() -> ApiException.internalError());
    }

}
