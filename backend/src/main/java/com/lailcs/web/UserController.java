package com.lailcs.web;

import com.lailcs.domain.Rows.UserRow;
import com.lailcs.dto.AuthDtos.PageResult;
import com.lailcs.dto.AuthDtos.UserBrief;
import com.lailcs.dto.AuthDtos.UserOut;
import com.lailcs.dto.AuthDtos.UserPatch;
import com.lailcs.repo.UserRepository;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.AuthService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/** 契约 §4.8：用户管理，仅 admin。 */
@RestController
@RequestMapping("/api/v1/users")
public class UserController {

    private final UserRepository users;
    private final AuthService auth;

    public UserController(UserRepository users, AuthService auth) {
        this.users = users;
        this.auth = auth;
    }

    @GetMapping
    public PageResult<UserOut> list(@CurrentUser AuthPrincipal principal,
                                    @RequestParam(defaultValue = "1") int page,
                                    @RequestParam(name = "page_size", defaultValue = "20") int pageSize) {
        requireAdmin(principal);
        int size = Math.max(1, Math.min(pageSize, 100));
        int p = Math.max(1, page);
        List<UserOut> items = users.page((p - 1) * size, size).stream().map(AuthService::toUserOut).toList();
        return new PageResult<>(items, users.count(), p, size);
    }

    /** [扩展] 任务分配下拉用：任何已登录用户都能看活跃成员列表。 */
    @GetMapping("/pickable")
    public List<UserBrief> pickable(@CurrentUser AuthPrincipal principal) {
        return users.activeUsers().stream().map(u -> new UserBrief(u.id(), u.username())).toList();
    }

    /** 只能停用别人 —— 停用自己会让当前会话立刻失效（契约要求 422）。 */
    @PatchMapping("/{userId}")
    public UserOut patch(@CurrentUser AuthPrincipal principal, @PathVariable UUID userId,
                         @RequestBody UserPatch body) {
        requireAdmin(principal);
        if (userId.equals(principal.id()) && Boolean.FALSE.equals(body.isActive())) {
            throw com.lailcs.common.ApiException.validationError("不能停用自己的账号", null);
        }
        UserRow target = users.findById(userId)
                .orElseThrow(() -> com.lailcs.common.ApiException.notFound("用户"));
        users.updateRoleAndActive(userId, body.role(), body.isActive());
        return AuthService.toUserOut(users.findById(target.id()).orElseThrow());
    }

    private void requireAdmin(AuthPrincipal principal) {
        if (!principal.isAdmin()) {
            throw com.lailcs.common.ApiException.forbidden("只有管理员可以管理用户");
        }
    }
}
