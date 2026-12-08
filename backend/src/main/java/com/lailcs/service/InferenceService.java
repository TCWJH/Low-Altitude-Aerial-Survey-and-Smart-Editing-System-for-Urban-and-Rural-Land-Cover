package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.common.TaskState;
import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.ImageRow;
import com.lailcs.domain.Rows.InferenceRow;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.StatsDtos.InferAccepted;
import com.lailcs.dto.StatsDtos.ProgressImage;
import com.lailcs.dto.StatsDtos.ProgressOut;
import com.lailcs.repo.ImageRepository;
import com.lailcs.repo.InferenceRepository;
import com.lailcs.repo.PolygonRepository;
import com.lailcs.repo.TaskRepository;
import com.lailcs.security.AuthPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 推理编排（后端侧）。
 *
 * <p>职责边界：本服务只负责"建批次 → 入队 → 聚合进度 → 收齐结果后写一个版本"，
 * 真正的推理在 inference 服务里（Java 版 mock 或真模型），二者只通过
 * <b>HTTP 启动 + Redis pubsub 进度 + HTTP 回调</b> 三种方式通信。
 *
 * <p>为什么必须"先 commit 再入队"：worker 可能在本事务提交前就抢到消息，
 * 那时它读不到 queued 行，会把任务误判成失败。
 */
@Service
public class InferenceService {

    private static final Logger log = LoggerFactory.getLogger(InferenceService.class);

    /** Redis 队列名（worker BRPOP 阻塞等待）。 */
    public static final String QUEUE_KEY = "lailcs:queue:infer";
    /** 进度频道前缀，与契约 §5 的 infer:progress:&lt;inference_id&gt; 一致。 */
    public static final String PROGRESS_CHANNEL = "infer:progress:";

    private static final List<String> ACTIVE = List.of("queued", "running");

    private final InferenceRepository inferences;
    private final ImageRepository images;
    private final PolygonRepository polygons;
    private final TaskService taskService;
    private final TaskRepository tasks;
    private final AppProperties props;
    private final ObjectMapper json;
    private final StringRedisTemplate redis;

    public InferenceService(InferenceRepository inferences, ImageRepository images, PolygonRepository polygons,
                            TaskService taskService, TaskRepository tasks, AppProperties props, ObjectMapper json,
                            StringRedisTemplate redis) {
        this.inferences = inferences;
        this.images = images;
        this.polygons = polygons;
        this.taskService = taskService;
        this.tasks = tasks;
        this.props = props;
        this.json = json;
        this.redis = redis;
    }

    /** 建批次：每张影像一条 queued，patches_total 取影像的切片数。 */
    @Transactional
    public InferAccepted start(AuthPrincipal principal, UUID taskId, String model, boolean tta, List<UUID> imageIds) {
        TaskRow task = taskService.getForEdit(principal, taskId, true);
        TaskState.ensureAction(task, "infer");

        List<ImageRow> targets = new ArrayList<>();
        for (ImageRow img : images.listByTask(task.id())) {
            if (imageIds == null || imageIds.isEmpty() || imageIds.contains(img.id())) {
                targets.add(img);
            }
        }
        if (targets.isEmpty()) {
            throw new ApiException(409, "TASK_STATE_INVALID", "任务没有影像，无法启动分析", null);
        }

        UUID batchId = UUID.randomUUID();
        List<UUID> ids = new ArrayList<>();
        int patchesTotal = 0;
        String variant = props.getModelVariant();
        boolean learned = "hrnet".equals(variant);
        String selectedModel = model == null ? props.getDefaultModel() : model;
        for (ImageRow img : targets) {
            UUID inferenceId = UUID.randomUUID();
            // 学习型模型现在也支持 tta（inference 侧对四个翻转做概率平均），所以原样透传；
            // 规则法分支忽略该开关。
            inferences.insert(inferenceId, task.id(), img.id(), batchId,
                    selectedModel, tta, img.patchesCount());
            ids.add(inferenceId);
            patchesTotal += img.patchesCount();
        }
        taskService.transition(task, TaskState.INFERRING);
        return new InferAccepted(task.id(), ids, patchesTotal);
    }

    /** 事务提交后调用：把批次投进 Redis 队列。 */
    public void enqueue(UUID taskId, UUID batchId) {
        redis.opsForList().leftPush(QUEUE_KEY, taskId + ":" + batchId);
        log.info("推理批次已入队 task={} batch={}", taskId, batchId);
    }

    /** 读进度：一律查库聚合，不从 Redis 缓存读（Redis 只用于 worker 提速）。 */
    public ProgressOut progress(TaskRow task) {
        UUID batchId = inferences.latestBatchId(task.id()).orElse(null);
        if (batchId == null) {
            return new ProgressOut(task.id(), null, 0, 0, 0, null, null, null,
                    null, null, null, List.of());
        }
        List<InferenceRow> rows = inferences.listByBatch(task.id(), batchId);
        int total = rows.stream().mapToInt(InferenceRow::patchesTotal).sum();
        int done = rows.stream().mapToInt(InferenceRow::patchesDone).sum();

        String status = aggregateStatus(task.status(), rows);
        int percent = total <= 0 ? (status.equals("succeeded") ? 100 : 0)
                : (int) Math.floor(done * 100.0 / total);
        if (!status.equals("succeeded") && percent >= 100) {
            percent = 99;
        }

        Long eta = null;
        java.time.OffsetDateTime started = rows.stream().map(InferenceRow::startedAt)
                .filter(java.util.Objects::nonNull).min(java.time.OffsetDateTime::compareTo).orElse(null);
        if (started != null && done > 0 && done < total) {
            long elapsed = Duration.between(started, java.time.OffsetDateTime.now()).getSeconds();
            eta = elapsed / done * (total - done);
        }

        InferenceRow running = rows.stream().filter(r -> "running".equals(r.status())).findFirst().orElse(null);
        String error = rows.stream().filter(r -> "failed".equals(r.status()))
                .map(InferenceRow::error).filter(java.util.Objects::nonNull).findFirst().orElse(null);
        if (error == null && "failed".equals(status)) error = "推理结果未能写入任务，可重新开始分析";
        java.time.OffsetDateTime finished = rows.stream().map(InferenceRow::finishedAt)
                .filter(java.util.Objects::nonNull).max(java.time.OffsetDateTime::compareTo).orElse(null);

        List<ProgressImage> perImage = rows.stream()
                .map(r -> new ProgressImage(r.imageId(), r.id(), r.status(), r.patchesTotal(), r.patchesDone()))
                .toList();

        return new ProgressOut(task.id(), status, percent, total, done,
                running == null ? null : running.imageId(),
                running == null ? null : running.currentPatch(),
                eta, error, started, finished, perImage);
    }

    /**
     * 聚合状态。注意"全部 succeeded"不等于推理结束——必须等前端能看到的多边形版本
     * 真正写完（任务转 reviewing，审核通过后为 done）才算 succeeded。
     */
    private String aggregateStatus(String taskStatus, List<InferenceRow> rows) {
        if (TaskState.UPLOADING.equals(taskStatus)) return "cancelled";
        if (TaskState.FAILED.equals(taskStatus)) {
            return "failed";
        }
        if (rows.stream().anyMatch(r -> "running".equals(r.status()))) {
            return "running";
        }
        if (rows.stream().anyMatch(r -> "failed".equals(r.status()))) {
            return "failed";
        }
        if (rows.stream().anyMatch(r -> "cancelled".equals(r.status()))) {
            return "cancelled";
        }
        if (rows.stream().allMatch(r -> "queued".equals(r.status()))) {
            return "queued";
        }
        boolean resultsCommitted = TaskState.REVIEWING.equals(taskStatus) || TaskState.DONE.equals(taskStatus);
        return resultsCommitted ? "succeeded" : "running";
    }

    /** 取消：本批未完成的标 cancelled，任务回 uploading（已推部分丢弃）。 */
    @Transactional
    public void cancel(AuthPrincipal principal, UUID taskId) {
        TaskRow task = taskService.getForEdit(principal, taskId, true);
        TaskState.ensureAction(task, "cancel");
        UUID batchId = inferences.latestBatchId(task.id()).orElse(null);
        if (batchId != null) {
            int n = inferences.cancelBatch(task.id(), batchId);
            log.info("取消任务 {} 的推理批次 {}，共 {} 条", task.id(), batchId, n);
        }
        taskService.transition(task, TaskState.UPLOADING);
    }

    /**
     * 全部影像成功后合并成一个版本：change_type=ai_infer，base_version 传 null
     * （存储过程允许 NULL 跳过乐观锁，只有 worker 能用这个口子）。
     */
    @Transactional
    public Integer commitResults(UUID taskId, UUID batchId, String changeLog) {
        TaskRow task = lockActiveBatch(taskId, batchId);
        if (task == null) {
            return null;
        }
        ArrayNode ops = json.createArrayNode();
        for (InferenceRow row : inferences.listByBatch(task.id(), batchId)) {
            if (!"succeeded".equals(row.status()) || row.resultPath() == null) {
                return null;
            }
            Path file = Path.of(row.resultPath());
            if (!Files.exists(file)) {
                throw new ApiException(500, "INTERNAL_ERROR", "读取推理结果失败：" + row.resultPath(), null);
            }
            try {
                JsonNode body = json.readTree(Files.readString(file, StandardCharsets.UTF_8));
                for (JsonNode feature : body.path("features")) {
                    JsonNode geometry = feature.path("geometry");
                    int classId = feature.path("properties").path("class_id").asInt(1);
                    Double confidence = feature.path("properties").path("confidence").isNumber()
                            ? feature.path("properties").path("confidence").asDouble() : null;
                    ObjectNode op = json.createObjectNode();
                    op.put("op", "create");
                    op.put("class_id", classId);
                    op.set("geometry", geometry);
                    op.put("source", "ai");
                    if (confidence != null) {
                        op.put("confidence", confidence);
                    }
                    op.put("reason", "AI 推理");
                    ops.add(op);
                }
            } catch (IOException e) {
                throw new ApiException(500, "INTERNAL_ERROR", "解析推理结果失败：" + row.resultPath(), null);
            }
        }
        if (ops.isEmpty()) {
            throw new ApiException(500, "INTERNAL_ERROR", "推理结果为空：没有任何可落库的图斑", null);
        }
        String opsJson;
        try {
            opsJson = json.writeValueAsString(ops);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw ApiException.internalError();
        }
        PolygonRepository.CommitResult result = polygons.commit(task.id(), null, "ai_infer",
                changeLog == null ? "AI 推理" : changeLog, null, opsJson);
        taskService.transition(task, TaskState.REVIEWING);
        return result.version();
    }

    /** 取消、重试和结果提交共用任务行锁，旧批次的收尾不能改变新批次。 */
    private TaskRow lockActiveBatch(UUID taskId, UUID batchId) {
        TaskRow task = tasks.findByIdForUpdate(taskId).orElse(null);
        if (task == null || !TaskState.INFERRING.equals(task.status())) return null;
        return inferences.latestBatchId(taskId).filter(batchId::equals).isPresent() ? task : null;
    }

    @Transactional
    public void failBatchIfActive(UUID taskId, UUID batchId, String error) {
        TaskRow task = lockActiveBatch(taskId, batchId);
        if (task == null) return;
        inferences.failUnfinishedBatch(taskId, batchId, error);
        taskService.transition(task, TaskState.FAILED);
    }

    public void markFailed(UUID inferenceId, String error) {
        inferences.markFailed(inferenceId, error);
    }

    public InferenceRepository repository() {
        return inferences;
    }
}
