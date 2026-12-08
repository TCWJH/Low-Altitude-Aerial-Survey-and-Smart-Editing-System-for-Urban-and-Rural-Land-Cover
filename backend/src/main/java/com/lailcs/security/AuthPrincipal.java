package com.lailcs.security;

import com.lailcs.domain.Rows.UserRow;

import java.util.UUID;

/**
 * 当前登录用户（拦截器解析 token 后放进 request attribute，再由参数解析器注入 controller）。
 */
public record AuthPrincipal(UserRow user) {

    public UUID id() {
        return user.id();
    }

    public String role() {
        return user.role();
    }

    public String username() {
        return user.username();
    }

    public boolean isAdmin() {
        return "admin".equals(user.role());
    }

    public boolean isReviewer() {
        return "reviewer".equals(user.role());
    }

    public boolean isSurveyor() {
        return "surveyor".equals(user.role());
    }

    /** admin 或 reviewer 能看全部任务。 */
    public boolean canSeeAllTasks() {
        return isAdmin() || isReviewer();
    }
}
