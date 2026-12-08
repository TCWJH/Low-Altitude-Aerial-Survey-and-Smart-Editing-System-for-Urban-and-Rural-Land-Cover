package com.lailcs.service;

import com.lailcs.common.ApiException;
import com.lailcs.domain.Rows.UserRow;
import com.lailcs.dto.AuthDtos.TokenOut;
import com.lailcs.dto.AuthDtos.UserOut;
import com.lailcs.repo.UserRepository;
import com.lailcs.security.JwtService;
import io.jsonwebtoken.Claims;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

/** 认证业务：登录 / 刷新 / 个人信息 / 注册。 */
@Service
public class AuthService {

    private final UserRepository users;
    private final PasswordEncoder encoder;
    private final JwtService jwt;

    public AuthService(UserRepository users, PasswordEncoder encoder, JwtService jwt) {
        this.users = users;
        this.encoder = encoder;
        this.jwt = jwt;
    }

    public static UserOut toUserOut(UserRow u) {
        return new UserOut(u.id(), u.username(), u.role(), u.displayName(), u.active(), u.createdAt());
    }

    /**
     * 登录。用户名不存在与密码错误返回**同一个** 401，避免被枚举账号；
     * 停用账号也是 401，但 message 明确说"账号已停用"（契约 §4.1）。
     */
    public TokenOut login(String username, String rawPassword) {
        UserRow user = users.findByUsername(username)
                .orElseThrow(() -> ApiException.authInvalidCredentials("用户名或密码错误"));
        if (!encoder.matches(rawPassword, user.passwordHash())) {
            throw ApiException.authInvalidCredentials("用户名或密码错误");
        }
        if (!user.active()) {
            throw ApiException.accountDisabled();
        }
        return issue(user);
    }

    public TokenOut refresh(String refreshToken) {
        Claims claims = jwt.parse(refreshToken, JwtService.TYPE_REFRESH);
        UUID userId;
        try {
            userId = UUID.fromString(claims.getSubject());
        } catch (IllegalArgumentException e) {
            throw ApiException.authTokenInvalid("令牌 subject 非法");
        }
        UserRow user = users.findById(userId)
                .orElseThrow(() -> ApiException.authTokenInvalid("用户不存在"));
        if (!user.active()) {
            throw ApiException.accountDisabled();
        }
        return issue(user);
    }

    public UserOut me(UUID userId) {
        return toUserOut(users.findById(userId).orElseThrow(() -> ApiException.authTokenInvalid("用户不存在")));
    }

    /** 注册：角色固定 surveyor，昵称可选；重名 → 409 USERNAME_TAKEN。 */
    @Transactional
    public UserOut register(String username, String rawPassword, String displayName) {
        if (users.existsByUsername(username)) {
            throw ApiException.usernameTaken();
        }
        UUID id = UUID.randomUUID();
        try {
            users.insert(id, username, encoder.encode(rawPassword), displayName, "surveyor");
        } catch (DataIntegrityViolationException e) {
            // 并发注册同名：唯一约束兜底
            throw ApiException.usernameTaken();
        }
        return me(id);
    }

    private TokenOut issue(UserRow user) {
        String access = jwt.createAccessToken(user.id(), user.role());
        String refresh = jwt.createRefreshToken(user.id(), user.role());
        return new TokenOut(access, refresh, "bearer", jwt.accessExpiresInSeconds(), toUserOut(user));
    }
}
