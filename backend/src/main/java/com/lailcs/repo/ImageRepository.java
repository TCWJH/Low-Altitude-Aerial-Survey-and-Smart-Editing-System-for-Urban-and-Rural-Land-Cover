package com.lailcs.repo;

import com.lailcs.domain.Rows.ImageRow;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** images 表访问。 */
@Repository
public class ImageRepository {

    private static final String COLS = """
            id, task_id, filename, file_path, preview_path, size_bytes, width, height, crs, resolution_m,
            ST_XMin(bbox) AS min_lon, ST_YMin(bbox) AS min_lat,
            ST_XMax(bbox) AS max_lon, ST_YMax(bbox) AS max_lat,
            patches_count, captured_at, mean_luma, harmonized_at, radiometry_method, radiometry_reference, created_at
            """;

    private static final RowMapper<ImageRow> MAP = (rs, i) -> new ImageRow(
            rs.getObject("id", UUID.class),
            rs.getObject("task_id", UUID.class),
            rs.getString("filename"),
            rs.getString("file_path"),
            rs.getString("preview_path"),
            rs.getLong("size_bytes"),
            rs.getInt("width"),
            rs.getInt("height"),
            rs.getString("crs"),
            (Double) rs.getObject("resolution_m"),
            (Double) rs.getObject("min_lon"),
            (Double) rs.getObject("min_lat"),
            (Double) rs.getObject("max_lon"),
            (Double) rs.getObject("max_lat"),
            rs.getInt("patches_count"),
            rs.getString("captured_at"),
            (Double) rs.getObject("mean_luma"),
            rs.getObject("harmonized_at", OffsetDateTime.class),
            rs.getString("radiometry_method"),
            rs.getObject("radiometry_reference", UUID.class),
            rs.getObject("created_at", OffsetDateTime.class));

    private final JdbcTemplate jdbc;

    public ImageRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** 写入一行影像元数据；bbox 用 EWKT 文本（SRID=4326;POLYGON(...)）。sha256 可为 null（历史数据）。 */
    @org.springframework.transaction.annotation.Transactional(propagation = org.springframework.transaction.annotation.Propagation.NESTED)
    public void insert(UUID id, UUID taskId, String filename, String filePath, String previewPath,
                       long sizeBytes, int width, int height, String crs, Double resolutionM,
                       String bboxWkt, int patchesCount, String capturedAt, String sha256, Double meanLuma) {
        jdbc.update("""
                        INSERT INTO images (id, task_id, filename, file_path, preview_path, size_bytes,
                                            width, height, crs, resolution_m, bbox, patches_count, captured_at, sha256,
                                            mean_luma)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ST_GeomFromEWKT(?), ?, ?, ?, ?)
                        """,
                id, taskId, filename, filePath, previewPath, sizeBytes, width, height, crs,
                resolutionM, bboxWkt, patchesCount, capturedAt, sha256, meanLuma);
    }

    /** 同一任务里是否已经有相同内容指纹的影像（去重用）。 */
    public Optional<ImageRow> findBySha256(UUID taskId, String sha256) {
        return jdbc.query("SELECT " + COLS + " FROM images WHERE task_id = ? AND sha256 = ?", MAP, taskId, sha256)
                .stream().findFirst();
    }

    public List<ImageRow> listByTask(UUID taskId) {
        return jdbc.query("SELECT " + COLS + " FROM images WHERE task_id = ? ORDER BY created_at", MAP, taskId);
    }

    public Optional<ImageRow> findById(UUID id) {
        return jdbc.query("SELECT " + COLS + " FROM images WHERE id = ?", MAP, id).stream().findFirst();
    }

    public void updatePreviewPath(UUID id, String previewPath) {
        jdbc.update("UPDATE images SET preview_path = ? WHERE id = ?", previewPath, id);
    }

    /**
     * 辐射归一化后改写影像行：文件指纹、亮度与归一化元信息一起更新。
     *
     * <p>刻意不复用 {@code updatePreviewPath}：归一化改了文件内容，若不同时更新
     * {@code sha256}/{@code mean_luma}，去重与可比性判断都会用旧值，属于静默错误。</p>
     */
    public void updateRaster(UUID id, String filePath, String sha256, Double meanLuma,
                             UUID referenceTaskId, String method) {
        jdbc.update("""
                UPDATE images
                   SET file_path = ?, sha256 = ?, mean_luma = ?,
                       harmonized_at = now(), radiometry_reference = ?, radiometry_method = ?
                 WHERE id = ?
                """, filePath, sha256, meanLuma, referenceTaskId, method, id);
    }

    public void delete(UUID id) {
        jdbc.update("DELETE FROM images WHERE id = ?", id);
    }
}
