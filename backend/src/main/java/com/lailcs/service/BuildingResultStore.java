package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** 每位成员在每景影像的最新候选和复核选择。对正式调查图斑无写入。 */
@Service
public class BuildingResultStore {
    private final ObjectMapper json;
    private final Path directory;

    public BuildingResultStore(ObjectMapper json, AppProperties properties) {
        this.json = json;
        this.directory = Path.of(properties.getResultDir()).resolve("building-extractions");
    }

    public synchronized Optional<ObjectNode> latest(UUID user, UUID image) {
        Path file = path(user, image);
        if (!Files.exists(file)) return Optional.empty();
        try {
            return Optional.of((ObjectNode) json.readTree(Files.readAllBytes(file)));
        } catch (IOException | ClassCastException e) {
            throw new ApiException(500, "BUILDING_STORAGE", "无法读取已保存的建筑候选");
        }
    }

    public synchronized ObjectNode save(UUID user, UUID image, JsonNode features) {
        if (!(features instanceof ObjectNode result) || !result.path("features").isArray()) {
            throw ApiException.inferenceUnavailable();
        }
        result.put("analysis_id", UUID.randomUUID().toString());
        result.put("review_revision", 0);
        result.putArray("excluded_ids");
        write(path(user, image), result);
        return result;
    }

    public synchronized ObjectNode review(UUID user, UUID image, UUID analysis, Integer revision, List<String> excluded) {
        var result = latest(user, image).orElseThrow(() -> ApiException.notFound("建筑提取结果"));
        if (analysis == null || revision == null || excluded == null || excluded.size() > result.path("features").size()) {
            throw ApiException.validationError("建筑复核范围或版本不完整", null);
        }
        if (!analysis.toString().equals(result.path("analysis_id").asText()) || revision != result.path("review_revision").asInt()) {
            throw ApiException.versionConflict();
        }
        Set<String> known = new HashSet<>();
        result.path("features").forEach(feature -> known.add(feature.path("id").asText()));
        if (!known.containsAll(excluded)) throw ApiException.validationError("包含不属于本次提取的候选编号", null);
        result.set("excluded_ids", json.valueToTree(excluded.stream().distinct().toList()));
        result.put("review_revision", revision + 1);
        write(path(user, image), result);
        return result;
    }

    public ObjectNode summary(UUID imageId, String filename, ObjectNode result) {
        var row = json.createObjectNode().put("image_id", imageId.toString()).put("filename", filename);
        for (String field : List.of("model", "analysis_id", "candidate_count", "threshold", "min_area_m2")) {
            row.set(field, result.path(field));
        }
        Set<String> excluded = new HashSet<>();
        result.path("excluded_ids").forEach(id -> excluded.add(id.asText()));
        int retained = 0;
        double area = 0;
        for (JsonNode feature : result.path("features")) {
            if (excluded.contains(feature.path("id").asText())) continue;
            retained++;
            area += feature.path("properties").path("area_m2").asDouble();
        }
        return row.put("retained_count", retained).put("retained_area_m2", area);
    }

    private Path path(UUID user, UUID image) {
        return directory.resolve(user.toString()).resolve(image + ".json");
    }

    private void write(Path path, ObjectNode result) {
        Path temporary = null;
        try {
            Files.createDirectories(path.getParent());
            temporary = Files.createTempFile(path.getParent(), "building-", ".tmp");
            json.writeValue(temporary.toFile(), result);
            Files.move(temporary, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            throw new ApiException(500, "BUILDING_STORAGE", "无法保存建筑候选或复核状态");
        } finally {
            if (temporary != null) {
                try { Files.deleteIfExists(temporary); } catch (IOException ignored) { }
            }
        }
    }
}
