package com.lailcs.unit;

import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.security.JwtService;
import io.jsonwebtoken.Claims;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** JWT：签发/解析/类型校验/过期，契约 §4.1 的 24h / 7d 与 401 AUTH_TOKEN_INVALID。 */
class JwtServiceTest {

    private static final String SECRET = "0123456789abcdef0123456789abcdef"; // 32 字节，正好达标

    private JwtService jwt;
    private UUID userId;

    @BeforeEach
    void setUp() {
        AppProperties props = new AppProperties();
        props.setJwtSecret(SECRET);
        props.setAccessTokenHours(24);
        props.setRefreshTokenDays(7);
        jwt = new JwtService(props);
        userId = UUID.randomUUID();
    }

    @Test
    @DisplayName("access token 能解析出 sub 与 role")
    void accessTokenRoundTrip() {
        String token = jwt.createAccessToken(userId, "surveyor");
        Claims claims = jwt.parse(token, JwtService.TYPE_ACCESS);
        assertEquals(userId.toString(), claims.getSubject());
        assertEquals("surveyor", claims.get("role", String.class));
        assertEquals(JwtService.TYPE_ACCESS, claims.get("type", String.class));
        assertNotNull(claims.getExpiration());
    }

    @Test
    @DisplayName("refresh token 不能当 access 用（类型校验）")
    void typeMismatchRejected() {
        String refresh = jwt.createRefreshToken(userId, "admin");
        ApiException e = assertThrows(ApiException.class,
                () -> jwt.parse(refresh, JwtService.TYPE_ACCESS));
        assertEquals(401, e.getStatus());
        assertEquals("AUTH_TOKEN_INVALID", e.getCode());
    }

    @Test
    @DisplayName("换一个密钥签出的 token 验签失败")
    void foreignSignatureRejected() {
        AppProperties other = new AppProperties();
        other.setJwtSecret("ffffffffffffffffffffffffffffffff");
        JwtService foreign = new JwtService(other);
        String token = foreign.createAccessToken(userId, "admin");
        assertThrows(ApiException.class, () -> jwt.parse(token, JwtService.TYPE_ACCESS));
    }

    @Test
    @DisplayName("乱写的 token 一律 401，不抛 500")
    void garbageRejected() {
        for (String bad : new String[]{"", "abc", "a.b.c", "eyJhbGciOiJIUzI1NiJ9.x.y"}) {
            assertThrows(ApiException.class, () -> jwt.parse(bad, JwtService.TYPE_ACCESS));
        }
    }

    @Test
    @DisplayName("expires_in 是 86400 秒（契约 §4.1 写死 24h）")
    void expiresIn() {
        assertEquals(86400L, jwt.accessExpiresInSeconds());
    }

    @Test
    @DisplayName("密钥不足 32 字节直接拒绝启动，避免线上才暴露")
    void shortSecretRejected() {
        AppProperties weak = new AppProperties();
        weak.setJwtSecret("too-short");
        IllegalStateException e = assertThrows(IllegalStateException.class, () -> new JwtService(weak));
        assertTrue(e.getMessage().contains("32"));
    }
}
