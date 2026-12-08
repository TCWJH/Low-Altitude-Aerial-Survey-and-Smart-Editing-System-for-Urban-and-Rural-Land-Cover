package com.lailcs.common;

/**
 * 统一错误响应体（契约 §1.4）。字段顺序：code / message / details。
 */
public record ErrorBody(String code, String message, Object details) {

    public static ErrorBody of(String code, String message, Object details) {
        return new ErrorBody(code, message, details);
    }
}
