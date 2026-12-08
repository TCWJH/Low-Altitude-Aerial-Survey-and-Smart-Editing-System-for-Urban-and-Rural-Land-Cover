package com.lailcs.service;

import com.lailcs.common.ApiException;
import com.lailcs.common.Classes;
import com.lailcs.dto.StatsDtos.StatsItem;
import com.lailcs.dto.StatsDtos.StatsOut;
import com.lailcs.repo.StatsRepository;
import com.lailcs.repo.StatsRepository.StatsRow;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 面积统计：一次 SQL 调用 sp_recalc_task_stats，Java 只做 ratio 归一化。
 *
 * <p>为什么不在 Java 里算面积：面积必须和导出、报告、DB 里的数完全一致，
 * 而换算口径（椭球面积）只写在 fn_area_m2 一处；任何一处自己算都会漂。
 */
@Service
public class StatsService {

    private final StatsRepository stats;

    public StatsService(StatsRepository stats) {
        this.stats = stats;
    }

    /**
     * @param version 目标版本（null = 任务当前版本）
     * @param bbox    统计范围（null = 全任务）
     * @param ids     指定图斑（null = 全部）；bbox 与 ids 同时给 → 422
     */
    public StatsOut get(UUID taskId, Integer version, double[] bbox, List<UUID> ids) {
        if (bbox != null && ids != null && !ids.isEmpty()) {
            throw ApiException.validationError("bbox 与 ids 只能二选一", null);
        }
        List<StatsRow> rows = stats.recalc(taskId, version, bbox, ids);
        double total = rows.stream().mapToDouble(StatsRow::areaM2).sum();

        List<StatsItem> items = new ArrayList<>();
        for (StatsRow row : rows) {
            double ratio = total <= 0 ? 0.0 : Math.round(row.areaM2() / total * 10000.0) / 10000.0;
            items.add(new StatsItem(row.classId(), row.areaM2(), row.areaMu(), row.polygonCount(), ratio));
        }

        String scope = bbox != null ? "bbox" : (ids != null && !ids.isEmpty() ? "ids" : "task");
        int resolvedVersion = version != null ? version : items.isEmpty() ? 0 : currentVersionOf(taskId);
        double totalMu = Math.round(total * Classes.MU_PER_M2 * 100.0) / 100.0;

        // 覆盖度只在"看整个任务/整个 bbox"时有意义：按 ids 挑几个图斑时，剩余面积不是"空洞"
        double uncovered = 0;
        double coverageRatio = 1;
        if (ids == null || ids.isEmpty()) {
            var coverage = stats.coverage(taskId, version, bbox);
            double scopeArea = coverage.scopeAreaM2();
            double covered = Math.min(coverage.coveredAreaM2(), scopeArea <= 0 ? coverage.coveredAreaM2() : scopeArea);
            uncovered = Math.max(0, scopeArea - covered);
            coverageRatio = scopeArea <= 0 ? 0 : Math.round(covered / scopeArea * 10000.0) / 10000.0;
        }
        double uncoveredMu = Math.round(uncovered * Classes.MU_PER_M2 * 100.0) / 100.0;
        return new StatsOut(taskId, resolvedVersion, scope, round2(total), totalMu,
                round2(uncovered), uncoveredMu, coverageRatio, items);
    }

    private int currentVersionOf(UUID taskId) {
        // 传 null 时存储过程用当前版本；这里补一个非空值给响应，不影响计算
        Integer v = stats.currentVersion(taskId);
        return v == null ? 0 : v;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }
}
