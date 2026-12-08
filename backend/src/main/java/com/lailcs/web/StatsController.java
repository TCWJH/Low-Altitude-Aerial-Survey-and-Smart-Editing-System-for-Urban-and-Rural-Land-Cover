package com.lailcs.web;

import com.lailcs.common.TaskState;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.StatsDtos.StatsOut;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.StatsService;
import com.lailcs.service.TaskService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/** 契约 §4.6：面积统计。bbox 与 ids 互斥。 */
@RestController
public class StatsController {

    private final StatsService stats;
    private final TaskService tasks;

    public StatsController(StatsService stats, TaskService tasks) {
        this.stats = stats;
        this.tasks = tasks;
    }

    @GetMapping("/api/v1/tasks/{taskId}/stats")
    public StatsOut get(@CurrentUser AuthPrincipal principal,
                        @PathVariable UUID taskId,
                        @RequestParam(required = false) Integer version,
                        @RequestParam(required = false) String bbox,
                        @RequestParam(required = false) String ids) {
        TaskRow task = tasks.getForView(principal, taskId);
        int selected = TaskState.resolveReadableVersion(task, version);
        return stats.get(taskId, selected, parseBbox(bbox), parseIds(ids));
    }

    private double[] parseBbox(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        String[] parts = text.split(",");
        if (parts.length != 4) {
            throw com.lailcs.common.ApiException.validationError("bbox 必须是 minLon,minLat,maxLon,maxLat", null);
        }
        double[] box = new double[4];
        for (int i = 0; i < 4; i++) {
            try {
                box[i] = Double.parseDouble(parts[i].trim());
            } catch (NumberFormatException e) {
                throw com.lailcs.common.ApiException.validationError("bbox 不是合法的数字", null);
            }
        }
        return box;
    }

    private List<UUID> parseIds(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Arrays.stream(text.split(",")).map(String::trim).filter(s -> !s.isEmpty())
                    .map(UUID::fromString).toList();
        } catch (IllegalArgumentException e) {
            throw com.lailcs.common.ApiException.validationError("ids 里有非法的 UUID", null);
        }
    }
}
