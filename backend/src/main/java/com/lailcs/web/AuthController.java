package com.lailcs.web;

import com.lailcs.dto.AuthDtos.LoginIn;
import com.lailcs.dto.AuthDtos.RefreshIn;
import com.lailcs.dto.AuthDtos.RegisterIn;
import com.lailcs.dto.AuthDtos.TokenOut;
import com.lailcs.dto.AuthDtos.UserOut;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.AuthService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 契约 §4.1：登录 / 刷新 / 当前用户 / 注册。 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final AuthService auth;

    public AuthController(AuthService auth) {
        this.auth = auth;
    }

    @PostMapping("/login")
    public TokenOut login(@Valid @RequestBody LoginIn body) {
        return auth.login(body.username(), body.password());
    }

    /** refresh token 换新的一对（access 过期前前端可以无缝续期）。 */
    @PostMapping("/refresh")
    public TokenOut refresh(@Valid @RequestBody RefreshIn body) {
        return auth.refresh(body.refreshToken());
    }

    @GetMapping("/me")
    public UserOut me(@CurrentUser AuthPrincipal principal) {
        return auth.me(principal.id());
    }

    /** 公开注册，role 固定 surveyor（契约 §4.1，禁止自选角色）。 */
    @PostMapping("/register")
    public ResponseEntity<UserOut> register(@Valid @RequestBody RegisterIn body) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(auth.register(body.username(), body.password(), body.displayName()));
    }
}
