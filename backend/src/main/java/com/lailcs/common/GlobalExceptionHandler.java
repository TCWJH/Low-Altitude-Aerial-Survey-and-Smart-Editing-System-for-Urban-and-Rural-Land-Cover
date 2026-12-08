package com.lailcs.common;

import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.validation.FieldError;
import org.springframework.web.HttpMediaTypeNotAcceptableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingRequestHeaderException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.servlet.NoHandlerFoundException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import java.util.ArrayList;
import java.util.List;

/**
 * 全局异常 → 契约统一错误体。
 *
 * <p>Python 版用的是 FastAPI exception handler；Java 版对应 @RestControllerAdvice。
 * 注意：这里不做请求体包裹，响应就是扁平的 {code,message,details}。
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(ApiException.class)
    public ResponseEntity<ErrorBody> handleApi(ApiException e) {
        return ResponseEntity.status(e.getStatus())
                .body(ErrorBody.of(e.getCode(), e.getMessage(), e.getDetails()));
    }

    /** Bean Validation（@Valid）失败 → 422 VALIDATION_ERROR，details 逐字段。 */
    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ErrorBody> handleValidation(MethodArgumentNotValidException e) {
        List<Object> details = new ArrayList<>();
        for (FieldError fe : e.getBindingResult().getFieldErrors()) {
            details.add(ApiException.fieldError(fe.getField(), fe.getDefaultMessage()));
        }
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
                .body(ErrorBody.of("VALIDATION_ERROR", "参数校验失败", details));
    }

    /** JSON 解析失败 / 类型不匹配 → 422（Python 版 FastAPI 也是 422）。 */
    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    public ResponseEntity<ErrorBody> handleBadBody(Exception e) {
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
                .body(ErrorBody.of("VALIDATION_ERROR", "请求参数格式不正确", null));
    }

    /**
     * 缺少必填的 query / form 参数 → 422，而不是 500。
     *
     * <p>典型场景：`DELETE /polygons/{id}` 忘了带 `base_version`。Spring 抛
     * MissingServletRequestParameterException，如果不显式处理会一路冒到 Exception 兜底，
     * 客户端拿到 500「服务器内部错误」，误以为后端崩了。
     */
    @ExceptionHandler(MissingServletRequestParameterException.class)
    public ResponseEntity<ErrorBody> handleMissingParam(MissingServletRequestParameterException e) {
        List<Object> details = List.of(
                ApiException.fieldError(e.getParameterName(), "该参数必填"));
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
                .body(ErrorBody.of("VALIDATION_ERROR", "缺少必填参数：" + e.getParameterName(), details));
    }

    /** 缺少必填请求头（如 X-Internal-Token 走 required=true 时）→ 422。 */
    @ExceptionHandler(MissingRequestHeaderException.class)
    public ResponseEntity<ErrorBody> handleMissingHeader(MissingRequestHeaderException e) {
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
                .body(ErrorBody.of("VALIDATION_ERROR", "缺少必填请求头：" + e.getHeaderName(), null));
    }

    /** Content-Type 不是 application/json（例如空 body 的 POST）→ 422，不能是 500。 */
    @ExceptionHandler({HttpMediaTypeNotSupportedException.class, HttpMediaTypeNotAcceptableException.class})
    public ResponseEntity<ErrorBody> handleMediaType(Exception e) {
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
                .body(ErrorBody.of("VALIDATION_ERROR", "请求的 Content-Type 不受支持，请使用 application/json", null));
    }

    /**
     * 上传请求本身不合法（multipart 边界缺失、文件字段名不对等）→ 422。
     *
     * <p>不处理的话会冒成 500，前端看到"服务器内部错误"以为是后端崩了；
     * 实际原因往往是表单构造错了。注意字段名写错时 Spring 抛的是
     * MissingServletRequestPartException，它**不是** MultipartException 的子类，
     * 必须单独列出来，否则仍然是 500。
     */
    @ExceptionHandler({org.springframework.web.multipart.MultipartException.class,
            org.springframework.web.multipart.support.MissingServletRequestPartException.class})
    public ResponseEntity<ErrorBody> handleMultipart(Exception e) {
        String detail = e instanceof org.springframework.web.multipart.support.MissingServletRequestPartException m
                ? "缺少文件字段：" + m.getRequestPartName()
                : "上传请求格式不正确：需要 multipart/form-data";
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
                .body(ErrorBody.of("VALIDATION_ERROR", detail + "（字段名必须是 files）", null));
    }

    /** 上传超过容器/Spring 的 multipart 上限 → 413。 */
    @ExceptionHandler(org.springframework.web.multipart.MaxUploadSizeExceededException.class)
    public ResponseEntity<ErrorBody> handleUploadTooLarge(Exception e) {
        return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE)
                .body(ErrorBody.of("IMAGE_TOO_LARGE", "上传文件超过大小上限", null));
    }

    @ExceptionHandler({NoHandlerFoundException.class, NoResourceFoundException.class})
    public ResponseEntity<ErrorBody> handleNoHandler(Exception e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ErrorBody.of("NOT_FOUND", "接口不存在", null));
    }

    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ErrorBody> handleMethod(HttpRequestMethodNotSupportedException e) {
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .body(ErrorBody.of("METHOD_NOT_ALLOWED", "请求方法不支持", null));
    }

    /**
     * 存储过程 RAISE EXCEPTION 的业务错误码翻译。
     *
     * <p>不加这一条，sp_commit_version 抛的 VERSION_CONFLICT / GEOMETRY_INVALID 会被当成
     * DataAccessException 一路冒到 500，契约要求的 409/422 全失效（乐观锁形同虚设）。
     */
    @ExceptionHandler(org.springframework.dao.DataAccessException.class)
    public ResponseEntity<ErrorBody> handleDb(org.springframework.dao.DataAccessException e) {
        ApiException mapped = DbErrors.translate(e);
        if (mapped != null) {
            return handleApi(mapped);
        }
        log.error("数据库访问异常", e);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(ErrorBody.of("INTERNAL_ERROR", "服务器内部错误", null));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ErrorBody> handleUnexpected(Exception e, HttpServletRequest req) {
        log.error("未处理异常 {} {}", req.getMethod(), req.getRequestURI(), e);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(ErrorBody.of("INTERNAL_ERROR", "服务器内部错误", null));
    }
}
