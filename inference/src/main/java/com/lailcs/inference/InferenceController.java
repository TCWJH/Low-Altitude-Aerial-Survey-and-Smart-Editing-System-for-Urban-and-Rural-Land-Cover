package com.lailcs.inference;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * 推理内部接口（契约 §5）：
 * <ul>
 *   <li>GET /infer/health —— worker/运维探活；</li>
 *   <li>POST /infer —— worker 投喂一张影像，立刻 202，真正的推理在后台线程。</li>
 * </ul>
 * 立即返回是硬要求：真模型一张 2048×1536 的片子要几十秒，同步返回会让 Celery/worker 超时。
 *
 * <p>MODEL_VARIANT=mock 走随机 mock（契约 §5.2）；=pixel 走像素规则分类（半真，协议不变）。
 */
@RestController
@RequestMapping
public class InferenceController {

    private final MockRunner mock;
    private final PixelRunner pixel;
    private final LandCoverModels models;

    @Value("${app.model-variant:mock}")
    private String modelVariant;

    @Value("${app.internal-token:dev-internal-token}")
    private String internalToken;

    public InferenceController(MockRunner mock, PixelRunner pixel, LandCoverModels models) {
        this.mock = mock;
        this.pixel = pixel;
        this.models = models;
    }

    private boolean usePixel() {
        return "pixel".equals(modelVariant);
    }

    private boolean useLearned() {
        return "hrnet".equals(modelVariant);
    }

    @GetMapping("/infer/health")
    public Map<String, Object> health() {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", "ok");
        body.put("model_variant", useLearned() ? modelVariant : usePixel() ? "pixel" : "mock");
        body.put("device", "cpu");
        var primary = models.defaultModel();
        body.put("model_loaded", !useLearned() || pixel.defaultReady(primary));
        body.put("model", useLearned() ? primary.name() : usePixel() ? "RGB/NDVI 像素规则" : "演示模拟");
        if (useLearned()) {
            body.put("reference_url", primary.referenceUrl());
            body.put("default_model_id", primary.id());
            body.put("models", models.all().stream().map(model -> Map.of(
                    "id", model.id(), "name", model.name(), "available", pixel.isAvailable(model),
                    "reference_url", model.referenceUrl())).toList());
        }
        return body;
    }

    @PostMapping("/infer")
    public ResponseEntity<Map<String, Object>> infer(@RequestBody MockRunner.InferRequest request,
            @org.springframework.web.bind.annotation.RequestHeader(value = "X-Internal-Token", required = false) String token) {
        if (useLearned() && (token == null || !MessageDigest.isEqual(internalToken.getBytes(StandardCharsets.UTF_8),
                token.getBytes(StandardCharsets.UTF_8)))) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", "内部服务授权失败"));
        }
        LandCoverModels.Model selected = null;
        if (useLearned()) {
            selected = request.model() == null ? models.defaultModel() : models.find(request.model());
            if (selected == null) return ResponseEntity.badRequest().body(Map.of("error", "未知的七类地表分割模型"));
            if (!pixel.isAvailable(selected)) {
                return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", "所选地表分割权重未安装或无法加载"));
            }
        }
        File file = new File(request.imagePath());
        if (!file.exists()) {
            Map<String, Object> error = new LinkedHashMap<>();
            error.put("inference_id", request.inferenceId());
            error.put("patches_total", 0);
            error.put("error", "影像不存在：" + request.imagePath());
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(error);
        }
        int patches;
        try {
            patches = ImageReaders.readMeta(file).patchesTotal();
        } catch (Exception e) {
            patches = 1;
        }
        if (usePixel() || useLearned()) {
            pixel.runAsync(request, selected);
        } else {
            mock.runAsync(request);
        }

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("inference_id", request.inferenceId() == null ? UUID.randomUUID() : request.inferenceId());
        body.put("patches_total", patches);
        body.put("status", "running");
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(body);
    }
}
