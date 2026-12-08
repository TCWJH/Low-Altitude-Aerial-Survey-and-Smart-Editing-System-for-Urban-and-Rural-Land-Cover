package com.lailcs.web;

import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.StatsDtos.InferAccepted;
import com.lailcs.dto.StatsDtos.InferStart;
import com.lailcs.dto.StatsDtos.ProgressOut;
import com.lailcs.dto.TaskDtos.TaskOut;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.InferenceService;
import com.lailcs.service.LandCoverModelService;
import com.lailcs.service.TaskService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.UUID;

/** 契约 §4.4：启动推理 / 查进度 / 取消。 */
@RestController
@RequestMapping("/api/v1/tasks/{taskId}")
public class InferenceController {

    private final InferenceService inference;
    private final TaskService tasks;
    private final LandCoverModelService models;

    public InferenceController(InferenceService inference, TaskService tasks, LandCoverModelService models) {
        this.inference = inference;
        this.tasks = tasks;
        this.models = models;
    }

    /**
     * 立即返回 202。注意事务边界：start() 在事务里写 queued 行并转 inferring，
     * 必须等事务提交后再入队，否则 worker 可能读到"还没提交"的空批次。
     */
    @PostMapping("/infer")
    public ResponseEntity<InferAccepted> start(@CurrentUser AuthPrincipal principal,
                                               @PathVariable UUID taskId,
                                               @RequestBody(required = false) InferStart body) {
        InferStart req = body == null ? new InferStart(null, null, null) : body;
        tasks.getForEdit(principal, taskId, true);
        InferAccepted accepted = inference.start(principal, taskId, models.resolve(req.model()),
                Boolean.TRUE.equals(req.tta()), req.imageIds());
        // 用 (taskId, batchId) 入队；batchId 从第一条 inference 拿
        if (!accepted.inferenceIds().isEmpty()) {
            var first = inference.repository().findById(accepted.inferenceIds().get(0)).orElseThrow();
            inference.enqueue(taskId, first.batchId());
        }
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(accepted);
    }

    @GetMapping("/progress")
    public ProgressOut progress(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        TaskRow task = tasks.getForView(principal, taskId);
        return inference.progress(task);
    }

    @PostMapping("/cancel")
    public TaskOut cancel(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        inference.cancel(principal, taskId);
        return tasks.get(principal, taskId);
    }
}
