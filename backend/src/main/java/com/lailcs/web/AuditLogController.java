package com.lailcs.web;

import com.lailcs.common.ApiException;
import com.lailcs.dto.AuthDtos.PageResult;
import com.lailcs.repo.AuditLogRepository;
import com.lailcs.repo.AuditLogRepository.AuditRow;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

/**
 * 审计日志查询（[扩展] 契约 §2.1：管理员可见）。
 *
 * <p>为什么需要它：任务被删、成果被改、越权尝试被拒，这些都要能事后追查。
 * 版本表只能说明"成果变了"，说明不了"谁在什么 IP 上试图删别人的任务"。</p>
 */
@RestController
@RequestMapping("/api/v1/audit-logs")
public class AuditLogController {

    /** 一条审计记录的对外形状（snake_case 由 Jackson 全局策略输出）。 */
    public record AuditLogOut(long id, OffsetDateTime at, UUID actorId, String actorUsername, String action,
                              String targetType, UUID targetId, Integer status, String ip, String requestId,
                              JsonNode detail) {
    }

    private final AuditLogRepository audit;
    private final ObjectMapper json;

    public AuditLogController(AuditLogRepository audit, ObjectMapper json) {
        this.audit = audit;
        this.json = json;
    }

    @GetMapping
    public PageResult<AuditLogOut> list(@CurrentUser AuthPrincipal principal,
                                        @RequestParam(defaultValue = "1") int page,
                                        @RequestParam(name = "page_size", defaultValue = "20") int pageSize,
                                        @RequestParam(required = false) String action,
                                        @RequestParam(required = false) String actor,
                                        @RequestParam(name = "target_id", required = false) UUID targetId) {
        if (!principal.isAdmin()) {
            throw ApiException.forbidden("只有管理员可以查看审计日志");
        }
        int safePage = Math.max(page, 1);
        int safeSize = Math.min(Math.max(pageSize, 1), 100);
        long total = audit.count(action, actor, targetId);
        List<AuditLogOut> items = audit.list(action, actor, targetId, (safePage - 1) * safeSize, safeSize)
                .stream().map(this::toOut).toList();
        return new PageResult<>(items, total, safePage, safeSize);
    }

    private AuditLogOut toOut(AuditRow r) {
        JsonNode detail = null;
        if (r.detail() != null) {
            try {
                detail = json.readTree(r.detail());
            } catch (Exception ignored) {
                // 历史脏数据不该让查询整体 500
            }
        }
        return new AuditLogOut(r.id(), r.at(), r.actorId(), r.actorUsername(), r.action(), r.targetType(),
                r.targetId(), r.status(), r.ip(), r.requestId(), detail);
    }
}
