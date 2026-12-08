package com.lailcs.repo;

import com.lailcs.domain.Rows.InferenceRow;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** inferences 表访问。percent 不落库，按 patches_done / patches_total 现算。 */
@Repository
public class InferenceRepository {

    private static final RowMapper<InferenceRow> MAP = (rs, i) -> new InferenceRow(
            rs.getObject("id", UUID.class),
            rs.getObject("task_id", UUID.class),
            rs.getObject("image_id", UUID.class),
            rs.getObject("batch_id", UUID.class),
            rs.getString("status"),
            rs.getString("model"),
            rs.getBoolean("tta"),
            rs.getInt("patches_total"),
            rs.getInt("patches_done"),
            (Integer) rs.getObject("current_patch"),
            rs.getString("result_path"),
            rs.getString("error"),
            rs.getObject("created_at", OffsetDateTime.class),
            rs.getObject("started_at", OffsetDateTime.class),
            rs.getObject("finished_at", OffsetDateTime.class));

    private final JdbcTemplate jdbc;

    public InferenceRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void insert(UUID id, UUID taskId, UUID imageId, UUID batchId, String model, boolean tta,
                       int patchesTotal) {
        jdbc.update("""
                        INSERT INTO inferences (id, task_id, image_id, batch_id, status, model, tta, patches_total)
                        VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)
                        """,
                id, taskId, imageId, batchId, model, tta, patchesTotal);
    }

    public Optional<InferenceRow> findById(UUID id) {
        return jdbc.query("SELECT * FROM inferences WHERE id = ?", MAP, id).stream().findFirst();
    }

    public Optional<InferenceRow> findByIdForUpdate(UUID id) {
        return jdbc.query("SELECT * FROM inferences WHERE id = ? FOR UPDATE", MAP, id).stream().findFirst();
    }

    /** 任务最新一批的 batch_id（进度与取消都以"最近一批"为准）。 */
    public Optional<UUID> latestBatchId(UUID taskId) {
        List<UUID> ids = jdbc.queryForList(
                "SELECT batch_id FROM inferences WHERE task_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
                UUID.class, taskId);
        return ids.stream().findFirst();
    }

    public List<InferenceRow> listByBatch(UUID taskId, UUID batchId) {
        return jdbc.query("SELECT * FROM inferences WHERE task_id = ? AND batch_id = ? ORDER BY created_at",
                MAP, taskId, batchId);
    }

    public boolean markRunning(UUID id) {
        return jdbc.update("""
                UPDATE inferences SET status = 'running', started_at = now()
                WHERE id = ? AND status = 'queued'
                """, id) == 1;
    }

    public void updateProgress(UUID id, int patchesDone, Integer currentPatch) {
        jdbc.update("""
                UPDATE inferences SET patches_done = ?, current_patch = ?
                WHERE id = ? AND status = 'running' AND patches_done <= ? AND ? <= patches_total
                """, patchesDone, currentPatch, id, patchesDone, patchesDone);
    }

    public void markSucceeded(UUID id, String resultPath) {
        jdbc.update("""
                UPDATE inferences SET status = 'succeeded', patches_done = patches_total,
                       result_path = ?, current_patch = NULL, finished_at = now()
                WHERE id = ? AND status IN ('queued', 'running')
                """, resultPath, id);
    }

    public void markFailed(UUID id, String error) {
        jdbc.update("""
                UPDATE inferences SET status = 'failed', error = ?, finished_at = now()
                WHERE id = ? AND status IN ('queued', 'running')
                """, error, id);
    }

    public void failUnfinishedBatch(UUID taskId, UUID batchId, String error) {
        jdbc.update("""
                UPDATE inferences SET status = 'failed', error = ?, finished_at = now()
                WHERE task_id = ? AND batch_id = ? AND status IN ('queued', 'running')
                """, error, taskId, batchId);
    }

    public void markCancelled(UUID id) {
        jdbc.update("""
                UPDATE inferences SET status = 'cancelled', finished_at = now()
                WHERE id = ? AND status IN ('queued', 'running')
                """, id);
    }

    /** 取消整批：queued / running 全标 cancelled，已完成的保留。 */
    public int cancelBatch(UUID taskId, UUID batchId) {
        return jdbc.update("""
                UPDATE inferences SET status = 'cancelled', finished_at = now()
                WHERE task_id = ? AND batch_id = ? AND status IN ('queued', 'running')
                """, taskId, batchId);
    }
}
