package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 认证链路：契约 §4.1（登录/刷新/me/注册）与 §1 的 401 错误码。 */
class AuthIT extends IntegrationTestBase {

    @Test
    @DisplayName("登录成功：双 token + expires_in=86400 + snake_case 字段")
    void loginOk() {
        ResponseEntity<String> resp = post("/api/v1/auth/login",
                Map.of("username", ADMIN, "password", ADMIN_PWD), null);
        assertEquals(200, resp.getStatusCode().value(), resp.getBody());
        JsonNode body = parse(resp.getBody());
        assertEquals(86400, body.path("expires_in").asInt());
        assertEquals("bearer", body.path("token_type").asText());
        assertFalse(body.path("access_token").asText().isBlank());
        assertFalse(body.path("refresh_token").asText().isBlank());
        assertEquals(ADMIN, body.path("user").path("username").asText());
        assertEquals("admin", body.path("user").path("role").asText());
        assertEquals("管理员", body.path("user").path("display_name").asText());
        assertTrue(body.path("user").path("is_active").asBoolean());
    }

    @Test
    @DisplayName("密码错误与用户不存在返回同一个 401 AUTH_INVALID_CREDENTIALS（不泄露账号是否存在）")
    void wrongPasswordAndUnknownUserSameError() {
        ResponseEntity<String> wrongPwd = post("/api/v1/auth/login",
                Map.of("username", ADMIN, "password", "nope"), null);
        ResponseEntity<String> unknown = post("/api/v1/auth/login",
                Map.of("username", "ghost", "password", "nope"), null);

        assertEquals(401, wrongPwd.getStatusCode().value());
        assertEquals(401, unknown.getStatusCode().value());
        assertEquals("AUTH_INVALID_CREDENTIALS", parse(wrongPwd.getBody()).path("code").asText());
        assertEquals("AUTH_INVALID_CREDENTIALS", parse(unknown.getBody()).path("code").asText());
        assertEquals(parse(wrongPwd.getBody()).path("message").asText(),
                parse(unknown.getBody()).path("message").asText());
    }

    @Test
    @DisplayName("没有 token 访问受保护接口 → 401 AUTH_TOKEN_INVALID")
    void missingToken() {
        ResponseEntity<String> resp = get("/api/v1/auth/me", null);
        assertEquals(401, resp.getStatusCode().value(), resp.getBody());
        assertEquals("AUTH_TOKEN_INVALID", parse(resp.getBody()).path("code").asText());
    }

    @Test
    @DisplayName("伪造 token → 401，不是 500")
    void forgedToken() {
        ResponseEntity<String> resp = get("/api/v1/auth/me", "a.b.c");
        assertEquals(401, resp.getStatusCode().value());
    }

    @Test
    @DisplayName("GET /auth/me 返回当前用户")
    void me() {
        String token = login(SURVEYOR, PWD);
        ResponseEntity<String> resp = get("/api/v1/auth/me", token);
        assertEquals(200, resp.getStatusCode().value());
        JsonNode body = parse(resp.getBody());
        assertEquals(SURVEYOR, body.path("username").asText());
        assertEquals("surveyor", body.path("role").asText());
    }

    @Test
    @DisplayName("refresh 能换到新的 access token，且 refresh token 不能直接访问业务接口")
    void refresh() {
        JsonNode loginBody = parse(post("/api/v1/auth/login",
                Map.of("username", ADMIN, "password", ADMIN_PWD), null).getBody());
        String refresh = loginBody.path("refresh_token").asText();

        ResponseEntity<String> refreshed = post("/api/v1/auth/refresh",
                Map.of("refresh_token", refresh), null);
        assertEquals(200, refreshed.getStatusCode().value(), refreshed.getBody());
        assertFalse(parse(refreshed.getBody()).path("access_token").asText().isBlank());

        // 用 refresh token 当 access 用必须被拒（类型校验）
        ResponseEntity<String> misuse = get("/api/v1/auth/me", refresh);
        assertEquals(401, misuse.getStatusCode().value());
    }

    @Test
    @DisplayName("注册是公开接口，角色固定 surveyor，重复用户名 409 USERNAME_TAKEN")
    void register() {
        ResponseEntity<String> ok = post("/api/v1/auth/register",
                Map.of("username", "newbie", "password", "secret123", "display_name", "新同事"), null);
        assertEquals(201, ok.getStatusCode().value(), ok.getBody());
        JsonNode body = parse(ok.getBody());
        assertEquals("surveyor", body.path("role").asText(), "注册不能自选角色");
        assertEquals("新同事", body.path("display_name").asText());

        ResponseEntity<String> dup = post("/api/v1/auth/register",
                Map.of("username", "newbie", "password", "secret123"), null);
        assertEquals(409, dup.getStatusCode().value());
        assertEquals("USERNAME_TAKEN", parse(dup.getBody()).path("code").asText());

        // 新账号能登录
        assertFalse(login("newbie", "secret123").isBlank());
    }

    @Test
    @DisplayName("注册参数校验：短口令 / 非法用户名 → 422")
    void registerValidation() {
        assertEquals(422, post("/api/v1/auth/register",
                Map.of("username", "okname", "password", "123"), null).getStatusCode().value());
        assertEquals(422, post("/api/v1/auth/register",
                Map.of("username", "bad name!", "password", "123456"), null).getStatusCode().value());
    }

    @Test
    @DisplayName("被停用的账号登录 → 401 且提示已停用")
    void disabledAccount() {
        jdbc.update("UPDATE users SET is_active = false WHERE username = ?", SURVEYOR);
        ResponseEntity<String> resp = post("/api/v1/auth/login",
                Map.of("username", SURVEYOR, "password", PWD), null);
        assertEquals(401, resp.getStatusCode().value());
        assertTrue(parse(resp.getBody()).path("message").asText().contains("停用"),
                parse(resp.getBody()).path("message").asText());
    }
}
