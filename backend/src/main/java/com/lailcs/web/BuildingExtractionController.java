package com.lailcs.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.ImageService;
import com.lailcs.service.BuildingResultStore;
import com.lailcs.service.LandCoverModelService;
import com.lailcs.service.TaskService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** 建筑候选成果只读取项目影像，任务可见范围与影像预览一致。 */
@RestController
public class BuildingExtractionController {
    private final TaskService tasks;
    private final ImageService images;
    private final BuildingResultStore results;
    private final LandCoverModelService landCover;
    private final AppProperties properties;
    private final ObjectMapper json;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    public BuildingExtractionController(TaskService tasks, ImageService images, AppProperties properties,
                                        ObjectMapper json, BuildingResultStore results, LandCoverModelService landCover) {
        this.tasks = tasks;
        this.images = images;
        this.properties = properties;
        this.json = json;
        this.results = results;
        this.landCover = landCover;
    }

    @GetMapping("/api/v1/buildings/model")
    public JsonNode model(@CurrentUser AuthPrincipal principal) {
        return call("/infer/buildings/model", null, Duration.ofSeconds(5));
    }

    @GetMapping("/api/v1/inference/model")
    public JsonNode landCoverModel(@CurrentUser AuthPrincipal principal) {
        return landCover.catalog();
    }

    @PostMapping("/api/v1/images/{imageId}/buildings")
    public JsonNode run(@CurrentUser AuthPrincipal principal, @PathVariable UUID imageId,
                        @RequestBody(required = false) Parameters parameters) {
        var image = images.get(imageId);
        tasks.getForView(principal, image.taskId());
        double threshold = parameters != null && parameters.threshold() != null ? parameters.threshold() : 0.5;
        double minArea = parameters != null && parameters.minAreaM2() != null ? parameters.minAreaM2() : 8;
        requireRange("threshold", threshold, 0.1, 0.95, "模型分数阈值");
        requireRange("min_area_m2", minArea, 0, 10000, "建筑最小面积");
        JsonNode candidates = call("/infer/buildings", Map.of("image_id", imageId, "image_path", image.filePath(),
                "threshold", threshold, "min_area_m2", minArea), Duration.ofSeconds(170));
        return results.save(principal.id(), imageId, candidates);
    }

    @GetMapping("/api/v1/images/{imageId}/buildings")
    public JsonNode latest(@CurrentUser AuthPrincipal principal, @PathVariable UUID imageId) {
        tasks.getForView(principal, images.get(imageId).taskId());
        return results.latest(principal.id(), imageId).orElseThrow(() -> ApiException.notFound("建筑提取结果"));
    }

    @PutMapping("/api/v1/images/{imageId}/buildings/selection")
    public JsonNode review(@CurrentUser AuthPrincipal principal, @PathVariable UUID imageId,
                           @RequestBody Selection selection) {
        tasks.getForView(principal, images.get(imageId).taskId());
        return results.review(principal.id(), imageId, selection.analysisId(), selection.reviewRevision(),
                selection.excludedIds());
    }

    @GetMapping("/api/v1/tasks/{taskId}/building-stats")
    public JsonNode buildingStats(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        tasks.getForView(principal, taskId);
        var result = json.createObjectNode();
        var items = result.putArray("items");
        for (var image : images.list(taskId)) {
            results.latest(principal.id(), image.id()).ifPresent(row -> items.add(results.summary(image.id(), image.filename(), row)));
        }
        return result;
    }

    private void requireRange(String field, double value, double min, double max, String label) {
        if (!Double.isFinite(value) || value < min || value > max) {
            String message = label + "须在 " + min + " 到 " + max + " 之间";
            throw ApiException.validationError(message, List.of(ApiException.fieldError(field, message)));
        }
    }

    private JsonNode call(String path, Map<String, Object> body, Duration timeout) {
        var request = HttpRequest.newBuilder(URI.create(properties.getInferenceUrl() + path))
                .header("X-Internal-Token", properties.getInternalToken()).timeout(timeout);
        try {
            if (body != null) {
                request.header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
            }
            var response = client.send(request.build(), HttpResponse.BodyHandlers.ofByteArray());
            JsonNode payload = json.readTree(response.body());
            return switch (response.statusCode()) {
                case 200 -> payload;
                case 404, 413, 422, 429, 503 -> throw new ApiException(response.statusCode(),
                        payload.path("code").asText("BUILDING_EXTRACTION_FAILED"),
                        payload.path("message").asText("建筑提取暂时不可用"));
                default -> throw ApiException.inferenceUnavailable();
            };
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw ApiException.inferenceUnavailable();
        } catch (java.net.http.HttpTimeoutException e) {
            throw new ApiException(504, "BUILDING_TIMEOUT", "建筑提取超时，请裁切较小范围后重试");
        } catch (IOException e) {
            throw ApiException.inferenceUnavailable();
        }
    }

    public record Parameters(Double threshold, Double minAreaM2) {}
    public record Selection(UUID analysisId, Integer reviewRevision, List<String> excludedIds) {}
}
