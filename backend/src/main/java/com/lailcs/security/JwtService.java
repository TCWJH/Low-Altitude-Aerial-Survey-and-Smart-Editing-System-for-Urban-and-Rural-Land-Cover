package com.lailcs.security;

import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.stereotype.Component;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.UUID;

/**
 * JWT 签发与校验（HS256）。
 *
 * <p>payload：sub=userId、role=角色、type=access|refresh。access 有效期 24h、refresh 7 天，
 * 与契约 §4.1 的 expires_in=86400 对应。
 */
@Component
public class JwtService {

    public static final String TYPE_ACCESS = "access";
    public static final String TYPE_REFRESH = "refresh";

    private final AppProperties props;
    private final SecretKey key;

    public JwtService(AppProperties props) {
        this.props = props;
        byte[] raw = props.getJwtSecret().getBytes(StandardCharsets.UTF_8);
        if (raw.length < 32) {
            // HS256 要求至少 256 bit；配置太短直接拒绝启动，避免线上才发现验签失败
            throw new IllegalStateException("app.jwt-secret 至少需要 32 字节（当前 " + raw.length + "）");
        }
        this.key = Keys.hmacShaKeyFor(raw);
    }

    public String createAccessToken(UUID userId, String role) {
        return create(userId, role, TYPE_ACCESS, Duration.ofHours(props.getAccessTokenHours()));
    }

    public String createRefreshToken(UUID userId, String role) {
        return create(userId, role, TYPE_REFRESH, Duration.ofDays(props.getRefreshTokenDays()));
    }

    private String create(UUID userId, String role, String type, Duration ttl) {
        Instant now = Instant.now();
        return Jwts.builder()
                .subject(userId.toString())
                .claim("role", role)
                .claim("type", type)
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(ttl)))
                .signWith(key)
                .compact();
    }

    /** 校验签名/有效期/类型，返回 claims；任何异常统一 401 AUTH_TOKEN_INVALID。 */
    public Claims parse(String token, String expectedType) {
        try {
            Claims claims = Jwts.parser().verifyWith(key).build().parseSignedClaims(token).getPayload();
            String type = claims.get("type", String.class);
            if (expectedType != null && !expectedType.equals(type)) {
                throw ApiException.authTokenInvalid("token 类型不正确");
            }
            if (claims.getSubject() == null) {
                throw ApiException.authTokenInvalid("token 缺少 subject");
            }
            return claims;
        } catch (JwtException | IllegalArgumentException e) {
            throw ApiException.authTokenInvalid("令牌无效或已过期");
        }
    }

    /** access token 的有效秒数，用于响应里的 expires_in。 */
    public long accessExpiresInSeconds() {
        return Duration.ofHours(props.getAccessTokenHours()).toSeconds();
    }
}
