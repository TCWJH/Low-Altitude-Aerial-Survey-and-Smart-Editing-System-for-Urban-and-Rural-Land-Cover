package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

class DeliveryPreflightIT extends IntegrationTestBase {
    @Test
    void verifiesCurrentVersionAgainstLiveReviewAndFieldChecks() throws Exception {
        String owner = login(SURVEYOR, PWD);
        String reviewer = login(REVIEWER, PWD);
        String task = createTask(owner, "交付核验闭环");
        String taskPath = "/api/v1/tasks/" + task;
        String deliveryPath = taskPath + "/delivery";
        JsonNode bbox = uploadTif(owner, task).path("uploaded").get(0).path("bbox");
        double west = bbox.get(0).asDouble() + .01;
        double south = bbox.get(1).asDouble() + .01;
        expect(200, post(taskPath + "/manual", Map.of(), owner));

        JsonNode empty = preflight(deliveryPath, 1, owner);
        assertEquals(0, empty.path("polygon_count").asInt());
        assertFalse(empty.path("verification_ready").asBoolean());
        assertCheck(empty, "review_required", "blocker");
        assertCheck(empty, "scope_required", "blocker");
        assertCheck(empty, "no_polygons", "blocker");
        expect(409, get(deliveryPath + "?mode=verified", owner));

        Object scope = rectangle(west, south, west + .012, south + .012);
        expect(200, rest.exchange(url(taskPath + "/survey-area"), HttpMethod.PUT,
                jsonEntity(Map.of("base_revision", 0, "geometry", scope), owner), String.class));
        expect(201, post(taskPath + "/polygons", Map.of("base_version", 1, "class_id", 7,
                "geometry", rectangle(west, south, west + .006, south + .012)), owner));

        var point = List.of(west + .002, south + .002);
        JsonNode issue = expect(200, post(taskPath + "/issues", Map.of("point", point,
                "category", "boundary", "comment", "核对图斑边界", "blocking", true), reviewer));
        var field = Map.of("title", "地块复核", "point", point, "category", "farmland",
                "priority", "normal", "detail", "确认现状", "due_date", "2020-01-01");
        JsonNode check = expect(201, post(taskPath + "/field-checks", field, owner));
        JsonNode pending = preflight(deliveryPath, 2, reviewer);
        assertEquals(1, pending.path("polygon_count").asInt());
        assertEquals(1, pending.path("scope_revision").asInt());
        assertEquals(50, pending.path("quality").path("coverage_percent").asDouble(), .01);
        assertEquals(1, pending.path("unresolved_blocking_issues").asInt());
        assertEquals(1, pending.path("pending_field_checks").asInt());
        assertEquals(1, pending.path("overdue_field_checks").asInt());
        assertCheck(pending, "blocking_issues", "blocker");
        assertCheck(pending, "pending_field_checks", "blocker");
        assertCheck(pending, "coverage_gaps", "advisory");
        assertEquals("working_copy", manifest(deliveryPath, owner).path("package_status").asText());

        String issuePath = "/api/v1/issues/" + issue.path("id").asText();
        expect(200, post(issuePath + "/fix", Map.of("note", "已现场核对"), owner));
        expect(200, post(issuePath + "/resolve", Map.of("action", "confirm"), reviewer));
        expect(200, post(taskPath + "/review", Map.of("action", "approve"), reviewer));
        assertCheck(preflight(deliveryPath, 2, owner), "pending_field_checks", "blocker");
        assertEquals("DELIVERY_PREFLIGHT_BLOCKED",
                expect(409, get(deliveryPath + "?mode=verified", owner)).path("code").asText());

        String checkPath = taskPath + "/field-checks/" + check.path("id").asText();
        expect(200, patch(checkPath, Map.of("base_revision", check.path("revision").asInt(),
                "status", "confirmed", "conclusion", "现场查验与登记一致"), owner));
        JsonNode verified = preflight(deliveryPath, 2, owner);
        assertTrue(verified.path("approved").asBoolean());
        assertTrue(verified.path("verification_ready").asBoolean());
        assertCheck(verified, "coverage_gaps", "advisory");
        JsonNode finalManifest = manifest(deliveryPath + "?version=2&mode=verified", owner);
        assertEquals("verified", finalManifest.path("package_status").asText());
        assertEquals("approved", finalManifest.path("release_status").asText());
        assertEquals(verified, finalManifest.path("preflight"));

        JsonNode historical = preflight(deliveryPath, 1, owner);
        assertCheck(historical, "historical_version", "blocker");
        assertTrue(historical.path("pending_field_checks").isNull());
        expect(409, get(deliveryPath + "?version=1&mode=verified", owner));
        expect(422, get(deliveryPath + "/preflight?version=100", owner));
    }

    private JsonNode preflight(String path, int version, String token) {
        return expect(200, get(path + "/preflight?version=" + version, token));
    }

    private JsonNode expect(int status, ResponseEntity<String> response) {
        assertEquals(status, response.getStatusCode().value(), response.getBody());
        return parse(response.getBody());
    }

    private static void assertCheck(JsonNode preflight, String code, String severity) {
        for (JsonNode item : preflight.path("checks")) {
            if (code.equals(item.path("code").asText())) {
                assertEquals(severity, item.path("severity").asText());
                return;
            }
        }
        fail(code + " missing in " + preflight);
    }

    private JsonNode manifest(String path, String token) throws IOException {
        ResponseEntity<byte[]> response = getBytes(path, token);
        assertEquals(200, response.getStatusCode().value());
        assertNotNull(response.getBody());
        Map<String, byte[]> entries = new HashMap<>();
        try (var zip = new ZipInputStream(new ByteArrayInputStream(response.getBody()))) {
            for (var entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
                entries.put(entry.getName(), zip.readAllBytes());
            }
        }
        assertTrue(entries.containsKey("survey-report.pdf"));
        assertTrue(entries.containsKey("land-cover.geojson"));
        assertTrue(entries.containsKey("manifest.json"));
        return parse(new String(entries.get("manifest.json"), StandardCharsets.UTF_8));
    }

    private static Map<String, Object> rectangle(double west, double south, double east, double north) {
        return Map.of("type", "Polygon", "coordinates", List.of(List.of(List.of(west, south),
                List.of(east, south), List.of(east, north), List.of(west, north), List.of(west, south))));
    }
}
