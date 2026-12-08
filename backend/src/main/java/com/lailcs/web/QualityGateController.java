package com.lailcs.web;

import com.lailcs.dto.ReviewIssueDtos.QualityGateReport;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.QualityGateService;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

/**
 * 基期质量门（[扩展]）：在拿这份成果做变化分析之前，先按规则自检一遍。
 *
 * <p>只有 POST 没有 GET：自检结果已经落到 {@code review_issues}（source=quality_gate），
 * 页面刷新后走 {@code GET /tasks/{id}/issues?source=quality_gate} 就能拿到，不需要另存一份报告。</p>
 *
 * <p>刻意做成"显式触发"而不是推理完成后自动跑：自动跑会让所有既有任务凭空多出几条问题，
 * 审核队列的计数、端到端用例全部受影响；显式触发把是否自检的决定权交给操作者。</p>
 */
@RestController
@RequestMapping("/api/v1")
public class QualityGateController {

    private final QualityGateService gate;

    public QualityGateController(QualityGateService gate) {
        this.gate = gate;
    }

    @PostMapping("/tasks/{taskId}/quality-gate")
    public QualityGateReport run(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        return gate.run(principal, taskId);
    }
}
