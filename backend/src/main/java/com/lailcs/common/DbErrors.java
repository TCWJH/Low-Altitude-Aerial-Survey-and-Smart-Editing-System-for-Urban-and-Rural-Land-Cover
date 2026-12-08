package com.lailcs.common;

import org.springframework.dao.DataAccessException;

import java.sql.SQLException;

/**
 * 把存储过程 {@code RAISE EXCEPTION 'CODE'} 翻译成契约 §1 的错误码。
 *
 * <p>背景：{@code sp_commit_version} 用 {@code RAISE EXCEPTION 'VERSION_CONFLICT'} 这类纯文本
 * 抛错，pgjdbc 拿到的是 SQLSTATE {@code P0001}（raise_exception），SQLSTATE 本身不携带业务语义，
 * 只能从错误消息里取第一个词当错误码。所以这里按消息前缀匹配，匹配不到就返回 null
 * （由调用方当 500 处理，避免把真正的数据库故障伪装成业务错误）。
 *
 * <p>契约 §1 映射：VERSION_CONFLICT → 409、GEOMETRY_INVALID → 422、VALIDATION_ERROR → 422、
 * NOT_FOUND → 404。
 */
public final class DbErrors {

    private DbErrors() {
    }

    /** 匹配不到业务错误码时返回 null。 */
    public static ApiException translate(DataAccessException e) {
        String message = rootMessage(e);
        if (message == null) {
            return null;
        }
        String head = message.trim().toUpperCase();
        if (head.startsWith("VERSION_CONFLICT")) {
            return ApiException.versionConflict();
        }
        if (head.startsWith("GEOMETRY_INVALID")) {
            return ApiException.geometryInvalid("几何无效：多边形自相交或格式不合法，请修正后重试");
        }
        if (head.startsWith("VALIDATION_ERROR")) {
            String detail = head.length() > "VALIDATION_ERROR".length()
                    ? message.trim().substring("VALIDATION_ERROR".length()).replaceFirst("^[:：]\\s*", "")
                    : "参数不合法";
            return ApiException.validationError(detail, null);
        }
        if (head.startsWith("NOT_FOUND")) {
            return ApiException.notFound("多边形");
        }
        return null;
    }

    /** 取最内层 cause 的消息（pgjdbc 的 PSQLException），并提取 "ERROR: XXX" 的部分。 */
    static String rootMessage(Throwable e) {
        Throwable cur = e;
        String message = null;
        while (cur != null) {
            if (cur instanceof SQLException) {
                message = cur.getMessage();
            }
            cur = cur.getCause();
        }
        if (message == null) {
            message = e.getMessage();
        }
        if (message == null) {
            return null;
        }
        // pgjdbc 的消息形如 "ERROR: VERSION_CONFLICT\n  Where: PL/pgSQL function ..."
        String trimmed = message.trim();
        int nl = trimmed.indexOf('\n');
        if (nl > 0) {
            trimmed = trimmed.substring(0, nl);
        }
        if (trimmed.startsWith("ERROR:")) {
            trimmed = trimmed.substring("ERROR:".length()).trim();
        }
        return trimmed;
    }
}
