package com.lailcs.service;

import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.repo.TaskRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;

/**
 * 回收站清理：删除超过保留期（默认 30 天）的任务，连同磁盘上的影像、预览、推理结果。
 *
 * <p>为什么不在删除时直接物理删：GIS 数据删错了无法重算，软删除 + 保留期给了"发现删错还能救"的窗口。
 * 真正清理只在每天凌晨跑一次，且每次限流 {@value #BATCH} 个任务，避免一次清理把 IO 打满。</p>
 */
@Component
public class TrashSweeper {

    private static final Logger log = LoggerFactory.getLogger(TrashSweeper.class);

    /** 保留天数：进回收站后多久物理清理。 */
    private static final long RETENTION_DAYS = 30;

    /** 单次清理上限：防止积压时一次扫几万个任务把库和磁盘拖死。 */
    private static final int BATCH = 50;

    private final TaskRepository tasks;
    private final AppProperties props;

    public TrashSweeper(TaskRepository tasks, AppProperties props) {
        this.tasks = tasks;
        this.props = props;
    }

    /** 每天 03:20 清理一次（避开上课时间）。 */
    @Scheduled(cron = "0 20 3 * * *")
    public void sweep() {
        purgeExpired();
    }

    /** 可手动调用的清理入口（管理端"立即清理"或测试用）；返回清理掉的任务数。 */
    public int purgeExpired() {
        List<TaskRow> expired = tasks.expiredTrash(RETENTION_DAYS, BATCH);
        int purged = 0;
        for (TaskRow task : expired) {
            try {
                deleteDirs(task.id());
                tasks.purge(task.id());
                purged++;
            } catch (RuntimeException e) {
                log.warn("清理回收站任务 {} 失败: {}", task.id(), e.toString());
            }
        }
        if (purged > 0) {
            log.info("回收站清理完成：物理删除 {} 个任务（保留期 {} 天）", purged, RETENTION_DAYS);
        }
        return purged;
    }

    private void deleteDirs(java.util.UUID taskId) {
        for (String root : new String[]{props.getUploadDir(), props.getPreviewDir(),
                props.getResultDir(), props.getReportDir()}) {
            Path dir = Path.of(root, taskId.toString());
            if (!Files.exists(dir)) {
                continue;
            }
            try (var walk = Files.walk(dir)) {
                walk.sorted(Comparator.reverseOrder()).forEach(p -> {
                    try {
                        Files.deleteIfExists(p);
                    } catch (IOException e) {
                        // 尽力而为：文件被占用时留到下次
                        log.debug("删除文件失败 {}: {}", p, e.toString());
                    }
                });
            } catch (IOException e) {
                log.warn("遍历目录失败 {}: {}", dir, e.toString());
            }
        }
    }
}
