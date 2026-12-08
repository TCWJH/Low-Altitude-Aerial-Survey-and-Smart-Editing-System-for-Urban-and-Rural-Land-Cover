package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.InferenceRow;
import com.lailcs.repo.InferenceRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

/**
 * 推理服务的内部回调处理（契约 §5）：inference → backend。
 *
 * <p>三条规则：
 * <ul>
 *   <li>任务被取消（cancelled）时，回调直接丢弃，不写盘也不改状态；</li>
 *   <li>失败回调把 error 落到 inferences.error，不写结果文件；</li>
 *   <li>成功回调把 FeatureCollection 落 /data/results/{id}.geojson，worker 收齐所有影像后再一次性写版本。</li>
 * </ul>
 */
@Service
public class InternalService {

    private static final Logger log = LoggerFactory.getLogger(InternalService.class);

    public record CallbackResult(String outcome) {
    }

    private final InferenceRepository inferences;
    private final AppProperties props;
    private final ObjectMapper json;

    public InternalService(InferenceRepository inferences, AppProperties props, ObjectMapper json) {
        this.inferences = inferences;
        this.props = props;
        this.json = json;
    }

    @org.springframework.transaction.annotation.Transactional
    public CallbackResult onDone(UUID inferenceId, JsonNode body) {
        InferenceRow row = inferences.findByIdForUpdate(inferenceId).orElseThrow(() -> ApiException.notFound("推理记录"));
        String status = body.path("status").asText("succeeded");

        if (!"queued".equals(row.status()) && !"running".equals(row.status())) {
            log.info("推理 {} 已结束于 {}，忽略迟到的回调", inferenceId, row.status());
            return new CallbackResult("ignored");
        }
        if ("failed".equals(status)) {
            inferences.markFailed(inferenceId, body.path("error").asText("推理失败"));
            return new CallbackResult("failed");
        }

        JsonNode features = body.path("features");
        if (features.isMissingNode() || features.isNull()) {
            inferences.markFailed(inferenceId, "推理服务未返回 features");
            return new CallbackResult("failed");
        }
        try {
            Path dir = Path.of(props.getResultDir());
            Files.createDirectories(dir);
            Path file = dir.resolve(inferenceId + ".geojson");
            Files.writeString(file, features.toString(), StandardCharsets.UTF_8);
            inferences.markSucceeded(inferenceId, file.toString());
            return new CallbackResult("succeeded");
        } catch (Exception e) {
            log.error("写入推理结果失败 inference={}", inferenceId, e);
            inferences.markFailed(inferenceId, "写入结果失败：" + e.getMessage());
            return new CallbackResult("failed");
        }
    }
}
