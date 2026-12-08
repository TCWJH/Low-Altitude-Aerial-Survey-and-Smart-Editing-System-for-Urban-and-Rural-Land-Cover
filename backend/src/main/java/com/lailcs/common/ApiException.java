package com.lailcs.common;

import java.util.Map;

/**
 * 业务异常。所有对外错误都通过它抛出，由 GlobalExceptionHandler 统一转成
 * {@code {"code":"...","message":"...","details":...}}（契约 §1.4 的扁平结构，没有 error 包裹）。
 */
public class ApiException extends RuntimeException {

    private final int status;
    private final String code;
    private final Object details;

    public ApiException(int status, String code, String message) {
        this(status, code, message, null);
    }

    public ApiException(int status, String code, String message, Object details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }

    public int getStatus() {
        return status;
    }

    public String getCode() {
        return code;
    }

    public Object getDetails() {
        return details;
    }

    // ---------- 契约 §1 的错误码快捷构造 ----------

    public static ApiException notFound(String what) {
        return new ApiException(404, "NOT_FOUND", what + "不存在");
    }

    public static ApiException forbidden(String message) {
        return new ApiException(403, "FORBIDDEN", message);
    }

    public static ApiException stateInvalid(String status) {
        return new ApiException(409, "TASK_STATE_INVALID", "任务当前状态为 " + status + "，不允许此操作");
    }

    public static ApiException versionConflict() {
        return new ApiException(409, "VERSION_CONFLICT", "版本冲突：数据已被其他操作修改，请刷新后重试");
    }

    public static ApiException validationError(String message, Object details) {
        return new ApiException(422, "VALIDATION_ERROR", message, details);
    }

    public static ApiException geometryInvalid(String message) {
        return new ApiException(422, "GEOMETRY_INVALID", message);
    }

    public static ApiException taskNameDuplicated() {
        return new ApiException(409, "TASK_NAME_DUPLICATED", "任务名称已存在");
    }

    public static ApiException usernameTaken() {
        return new ApiException(409, "USERNAME_TAKEN", "用户名已被占用");
    }

    public static ApiException imageLimitExceeded(int limit) {
        return new ApiException(400, "IMAGE_LIMIT_EXCEEDED", "任务影像数量不能超过 " + limit + " 张");
    }

    public static ApiException imageTooLarge(int limitMb) {
        return new ApiException(413, "IMAGE_TOO_LARGE", "单个影像不能超过 " + limitMb + " MB");
    }

    public static ApiException authInvalidCredentials() {
        return new ApiException(401, "AUTH_INVALID_CREDENTIALS", "用户名或密码错误");
    }

    /** 登录失败时统一用一个措辞，避免通过 message 差异枚举账号。 */
    public static ApiException authInvalidCredentials(String message) {
        return new ApiException(401, "AUTH_INVALID_CREDENTIALS", message);
    }

    public static ApiException accountDisabled() {
        return new ApiException(401, "AUTH_INVALID_CREDENTIALS", "账号已停用");
    }

    public static ApiException authTokenInvalid(String message) {
        return new ApiException(401, "AUTH_TOKEN_INVALID", message);
    }

    public static ApiException inferenceUnavailable() {
        return new ApiException(503, "INFERENCE_UNAVAILABLE", "推理服务不可用");
    }

    public static ApiException internalError() {
        return new ApiException(500, "INTERNAL_ERROR", "服务器内部错误");
    }

    public static Map<String, Object> fieldError(String field, String message) {
        return Map.of("field", field, "message", message);
    }
}
