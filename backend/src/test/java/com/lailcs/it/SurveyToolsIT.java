package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;

class SurveyToolsIT extends IntegrationTestBase {
    private static Map<String, Object> rectangle(double west, double south, double east, double north) {
        return Map.of("type","Polygon","coordinates", List.of(List.of(List.of(west,south),
                List.of(east,south),List.of(east,north),List.of(west,north),List.of(west,south))));
    }

    private ResponseEntity<String> save(String path, String token, int base, Object geometry) {
        return rest.exchange(url(path + "/survey-area"), HttpMethod.PUT,
                jsonEntity(Map.of("base_revision", base, "geometry", geometry), token), String.class);
    }

    @Test
    void narrowGapAlongSubdividedLongBoundary() throws Exception {
        String owner = login(SURVEYOR, PWD);
        String id = createTask(owner, "长边狭缝");
        String path = "/api/v1/tasks/" + id;
        uploadTif(owner, id);
        assertEquals(200, save(path, owner, 0, rectangle(117,30.8,117.6,31.1)).getStatusCode().value());
        post(path + "/manual", Map.of(), owner);
        var edge = List.of(List.of(117.0,30.800001), List.of(117.2,30.800001),
                List.of(117.4,30.800001), List.of(117.6,30.800001), List.of(117.6,31.1),
                List.of(117.0,31.1), List.of(117.0,30.800001));
        var shape = Map.of("type","Polygon","coordinates",List.of(edge));
        assertEquals(201, post(path + "/polygons", Map.of("base_version",1,"class_id",7,"geometry",shape), owner).getStatusCode().value());
        JsonNode quality = parse(get(path + "/survey-area/quality", owner).getBody());
        double scope = quality.path("scope_m2").asDouble();
        double gap = quality.path("gap_m2").asDouble();
        assertTrue(gap > 0 && gap < scope * 0.00001);
        assertEquals(scope, gap + quality.path("covered_m2").asDouble(), scope * 0.000001);
    }

    @Test
    void manualMappingAndRevisionChecks() throws Exception {
        String owner = login(SURVEYOR, PWD);
        String reviewer = login(REVIEWER, PWD);
        String id = createTask(owner, "人工调查测试");
        String path = "/api/v1/tasks/" + id;
        assertEquals(409, post(path + "/manual",Map.of(),owner).getStatusCode().value());
        JsonNode image = uploadTif(owner,id).path("uploaded").get(0);
        double x = image.path("bbox").get(0).asDouble() + 0.01;
        double y = image.path("bbox").get(1).asDouble() + 0.01;
        var scope = rectangle(x,y,x+.01,y+.01);

        assertEquals(0, parse(get(path+"/survey-area",owner).getBody()).get("revision").asInt());
        assertEquals(403, save(path,reviewer,0,scope).getStatusCode().value());
        var saved = save(path,owner,0,scope);
        assertEquals(200,saved.getStatusCode().value(),saved.getBody());
        assertEquals(1,parse(saved.getBody()).get("revision").asInt());
        assertEquals(409,save(path,owner,0,scope).getStatusCode().value());
        assertEquals(422,save(path,owner,1,rectangle(1,2,2,3)).getStatusCode().value());
        var started = post(path+"/manual",Map.of(),owner);
        assertEquals(200,started.getStatusCode().value(),started.getBody());
        assertEquals(1,parse(started.getBody()).get("current_version").asInt());
        assertEquals(409,post(path+"/manual",Map.of(),owner).getStatusCode().value());
        assertEquals(409,post(path+"/infer",Map.of(),owner).getStatusCode().value());
        var emptyResponse = get(path+"/survey-area/quality?version=1&revision=1",reviewer);
        assertEquals(200,emptyResponse.getStatusCode().value(),emptyResponse.getBody());
        JsonNode empty = parse(emptyResponse.getBody());
        assertEquals(0,empty.get("covered_m2").asDouble(),0.001);
        assertEquals(empty.get("scope_m2").asDouble(),empty.get("gap_m2").asDouble(),0.01);
        // Unclipped source polygons can overlap, unlike the interactive manual drawing tool.
        var ops = List.of(
                Map.of("op","create","class_id",2,"geometry",rectangle(x-.001,y,x+.006,y+.01)),
                Map.of("op","create","class_id",7,"geometry",rectangle(x+.005,y,x+.009,y+.01)));
        jdbc.queryForMap("SELECT * FROM sp_commit_version(?, 1, 'create', '原始图斑', NULL, ?::jsonb)",
                UUID.fromString(id),json.writeValueAsString(ops));
        var checked = get(path+"/survey-area/quality?version=2&revision=1",owner);
        assertEquals(200,checked.getStatusCode().value(),checked.getBody());
        JsonNode q = parse(checked.getBody());
        double entire = q.get("scope_m2").asDouble();
        assertEquals(.90,q.get("covered_m2").asDouble()/entire,0.0001);
        for (String metric : List.of("gap_m2","overlap_m2","outside_m2")) {
            assertEquals(.10,q.get(metric).asDouble()/entire,0.0001,metric);
        }
        assertTrue(q.get("overlaps").has("coordinates"));
        assertEquals(200,save(path,owner,1,rectangle(x,y,x+.006,y+.01)).getStatusCode().value());
        JsonNode historical = parse(get(path+"/survey-area/quality?version=2&revision=1",reviewer).getBody());
        assertEquals(entire,historical.get("scope_m2").asDouble(),0.01);
        assertEquals(2,parse(get(path+"/survey-area/quality",owner).getBody()).get("revision").asInt());
        assertEquals(422,get(path+"/survey-area/quality?version=120",owner).getStatusCode().value());
        assertEquals(422,post(path+"/report",Map.of("version",120),owner).getStatusCode().value());
        var old = get(path+"/versions/1",owner);
        assertEquals(0,parse(old.getBody()).get("features").size());
        var restored = post(path+"/versions/1/restore",Map.of("base_version",2,"reason","返回空白底版"),owner);
        assertEquals(200,restored.getStatusCode().value(),restored.getBody());
        assertEquals(3,parse(restored.getBody()).get("version").asInt());
        assertEquals(2,parse(get(path+"/versions/2",owner).getBody()).get("features").size());
        var pdf = parse(post(path+"/report",Map.of("version",2),owner).getBody());
        assertEquals("ready",pdf.get("status").asText());
        assertEquals("application/pdf",getBytes(path+"/report/"+pdf.get("id").asText()+"?download=1",owner)
                .getHeaders().getContentType().toString());
    }
}
