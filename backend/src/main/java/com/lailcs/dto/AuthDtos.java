package com.lailcs.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/**
 * 通用与认证相关 DTO。
 *
 * <p>字段名用 camelCase 写，Jackson 全局 SNAKE_CASE 策略输出为契约要求的 snake_case
 * （access_token / display_name / is_active ...）。
 */
public final class AuthDtos {

    private AuthDtos() {
    }

    /** 契约 §3 UserBrief：出现在 owner / modified_by / changed_by 里。 */
    public record UserBrief(UUID id, String username) {
    }

    /** 契约 §3 User：注册与用户管理返回。 */
    public record UserOut(UUID id, String username, String role, String displayName,
                          boolean isActive, OffsetDateTime createdAt) {
    }

    /** 契约 §4.1 login / refresh 响应。expires_in 必须与 access token 有效期一致（86400）。 */
    public record TokenOut(String accessToken, String refreshToken, String tokenType,
                           long expiresIn, UserOut user) {
    }

    public record LoginIn(@NotBlank String username, @NotBlank String password) {
    }

    public record RefreshIn(@NotBlank String refreshToken) {
    }

    /** 契约 §4.1：username 3-32 位字母数字下划线，password ≥6，role 固定 surveyor。 */
    public record RegisterIn(
            @NotBlank @Pattern(regexp = "^[A-Za-z0-9_]{3,32}$", message = "用户名只能包含字母、数字和下划线，长度 3-32")
            String username,
            @NotBlank @Size(min = 6, max = 64, message = "密码长度 6-64 位") String password,
            @Size(max = 50, message = "昵称最多 50 字") String displayName) {
    }

    /** 契约 §4.8：管理员只能改 role / is_active。 */
    public record UserPatch(String role, Boolean isActive) {
    }

    /** 契约 §3 ReviewRecord：审核记录（submit / approve / reject）。 */
    public record ReviewRecordOut(String action, String comment, UserBrief by, OffsetDateTime at) {
    }

    /** 分页容器：契约里 page 类接口统一 {items,total,page,page_size}。 */
    public record PageResult<T>(List<T> items, long total, int page, int pageSize) {
    }
}
