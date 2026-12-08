package com.lailcs.web;

import com.lailcs.dto.ReviewIssueDtos.ReviewIssueCreate;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueFix;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueOut;
import com.lailcs.dto.ReviewIssueDtos.ReviewIssueResolve;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.ReviewIssueService;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/** [扩展] 图斑级审核问题（契约 §4.10）。 */
@RestController
@RequestMapping("/api/v1")
public class ReviewIssueController {

    private final ReviewIssueService issues;

    public ReviewIssueController(ReviewIssueService issues) {
        this.issues = issues;
    }

    /**
     * @param source {@code manual} 只看人工问题、{@code quality_gate} 只看自检，缺省全部
     * @param sort   {@code confidence} 时按置信度升序（审核队列先看模型最没把握的）
     */
    @GetMapping("/tasks/{taskId}/issues")
    public List<ReviewIssueOut> list(@CurrentUser AuthPrincipal principal,
                                     @PathVariable UUID taskId,
                                     @RequestParam(required = false) String status,
                                     @RequestParam(required = false) String source,
                                     @RequestParam(required = false) String sort) {
        return issues.list(principal, taskId, status, source, sort);
    }

    /** 待处理数量按来源拆分，前端"待处理 (M) / 系统自检 (N)"两个 tab 各取一个。 */
    @GetMapping("/tasks/{taskId}/issues/counts")
    public java.util.Map<String, Long> counts(@CurrentUser AuthPrincipal principal,
                                              @PathVariable UUID taskId) {
        return issues.openCounts(principal, taskId);
    }

    @PostMapping("/tasks/{taskId}/issues")
    public ReviewIssueOut create(@CurrentUser AuthPrincipal principal,
                                 @PathVariable UUID taskId,
                                 @Valid @RequestBody ReviewIssueCreate body) {
        return issues.create(principal, taskId, body);
    }

    @PostMapping("/issues/{issueId}/fix")
    public ReviewIssueOut fix(@CurrentUser AuthPrincipal principal,
                              @PathVariable UUID issueId,
                              @Valid @RequestBody ReviewIssueFix body) {
        return issues.fix(principal, issueId, body);
    }

    @PostMapping("/issues/{issueId}/resolve")
    public ReviewIssueOut resolve(@CurrentUser AuthPrincipal principal,
                                  @PathVariable UUID issueId,
                                  @Valid @RequestBody ReviewIssueResolve body) {
        return issues.resolve(principal, issueId, body);
    }

    @PostMapping("/issues/{issueId}/cancel")
    public ReviewIssueOut cancel(@CurrentUser AuthPrincipal principal,
                                 @PathVariable UUID issueId) {
        return issues.cancel(principal, issueId);
    }
}
