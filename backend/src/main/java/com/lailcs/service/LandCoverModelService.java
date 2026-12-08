package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;

/** The inference service is the single authority for installed segmentation weights. */
@Service
public class LandCoverModelService {
    private final AppProperties properties;
    private final ObjectMapper json;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    public LandCoverModelService(AppProperties properties, ObjectMapper json) {
        this.properties = properties;
        this.json = json;
    }

    public JsonNode catalog() {
        try {
            var request = HttpRequest.newBuilder(URI.create(properties.getInferenceUrl() + "/infer/health"))
                    .timeout(Duration.ofSeconds(12)).GET().build();
            var response = client.send(request, HttpResponse.BodyHandlers.ofByteArray());
            if (response.statusCode() != 200) throw ApiException.inferenceUnavailable();
            return json.readTree(response.body());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw ApiException.inferenceUnavailable();
        } catch (IOException e) {
            throw ApiException.inferenceUnavailable();
        }
    }

    public String resolve(String requested) {
        if (!"hrnet".equals(properties.getModelVariant())) return requested;
        JsonNode status = catalog();
        String desired = requested == null || requested.isBlank() ? status.path("default_model_id").asText() : requested;
        for (JsonNode model : status.path("models")) {
            if (!desired.equals(model.path("id").asText())) continue;
            if (model.path("available").asBoolean(false)) return desired;
            throw new ApiException(503, "LAND_COVER_MODEL_UNAVAILABLE", "所选模型未安装或无法加载，请重新选择可用模型");
        }
        if (desired.isBlank()) throw ApiException.inferenceUnavailable();
        throw ApiException.validationError("未知的七类地表分割模型",
                List.of(ApiException.fieldError("model", "请使用推理服务提供的模型编号")));
    }
}
