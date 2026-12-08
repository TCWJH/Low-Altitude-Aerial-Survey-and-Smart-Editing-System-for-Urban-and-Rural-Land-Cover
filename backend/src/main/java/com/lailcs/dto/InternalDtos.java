package com.lailcs.dto;

import com.fasterxml.jackson.databind.JsonNode;

/** 内部接口 DTO（契约 §5：inference → backend 的回调）。 */
public final class InternalDtos {

    private InternalDtos() {
    }

    /**
     * 推理完成回调。
     * succeeded 时 features 是 FeatureCollection；failed 时 features 为 null、error 写原因。
     */
    public record InferCallback(String status, String error, Long elapsedMs, JsonNode features) {
    }
}
