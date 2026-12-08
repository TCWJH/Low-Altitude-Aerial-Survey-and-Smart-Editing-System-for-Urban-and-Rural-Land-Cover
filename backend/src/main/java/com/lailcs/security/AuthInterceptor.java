package com.lailcs.security;

import com.lailcs.common.ApiException;
import com.lailcs.domain.Rows.UserRow;
import com.lailcs.repo.UserRepository;
import io.jsonwebtoken.Claims;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

import java.util.UUID;

/**
 * Bearer token 拦截器：解析 access token → 查库 → 挂到 request attribute。
 *
 * <p>不用 Spring Security 过滤器链：本项目只有"登录拿 token + 三档角色"，
 * 自己写一个拦截器比配置 SecurityFilterChain 更直观，也少一堆默认行为（CSRF、默认登录页等）。
 */
@Component
public class AuthInterceptor implements HandlerInterceptor {

    public static final String ATTR = "lailcs.authPrincipal";

    private final JwtService jwt;
    private final UserRepository users;

    public AuthInterceptor(JwtService jwt, UserRepository users) {
        this.jwt = jwt;
        this.users = users;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
            return true;
        }
        String header = request.getHeader("Authorization");
        if (header == null || !header.regionMatches(true, 0, "Bearer ", 0, 7)) {
            throw ApiException.authTokenInvalid("缺少 Authorization: Bearer 令牌");
        }
        String token = header.substring(7).trim();
        Claims claims = jwt.parse(token, JwtService.TYPE_ACCESS);
        UUID userId;
        try {
            userId = UUID.fromString(claims.getSubject());
        } catch (IllegalArgumentException e) {
            throw ApiException.authTokenInvalid("令牌 subject 非法");
        }
        UserRow user = users.findById(userId)
                .orElseThrow(() -> ApiException.authTokenInvalid("用户不存在"));
        if (!user.active()) {
            throw ApiException.authTokenInvalid("账号已停用");
        }
        request.setAttribute(ATTR, new AuthPrincipal(user));
        return true;
    }
}
