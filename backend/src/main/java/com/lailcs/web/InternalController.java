package com.lailcs.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.service.InternalService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.UUID;

/**
 * 内部接口（契约 §5）：只给 inference 容器调用，用 X-Internal-Token 认证。
 *
 * <p>注意这里<b>刻意不挂 /api/v1 前缀</b>：契约 §5 的地址就是
 * /internal/infer/{id}/done，前端永远看不到这个路径。
 */
@RestController
public class InternalController {

    private final InternalService internal;
    private final AppProperties props;

    public InternalController(InternalService internal, AppProperties props) {
        this.internal = internal;
        this.props = props;
    }

    @PostMapping("/internal/infer/{inferenceId}/done")
    public Map<String, String> done(@RequestHeader(name = "X-Internal-Token", required = false) String token,
                                    @PathVariable UUID inferenceId,
                                    @RequestBody JsonNode body) {
        if (token == null || !token.equals(props.getInternalToken())) {
            throw ApiException.forbidden("内部令牌无效");
        }
        return Map.of("outcome", internal.onDone(inferenceId, body).outcome());
    }

    @GetMapping("/internal/health")
    public Map<String, String> health() {
        return Map.of("status", "ok", "service", "backend");
    }
}
