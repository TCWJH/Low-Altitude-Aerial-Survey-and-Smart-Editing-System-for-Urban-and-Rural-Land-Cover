package com.lailcs.service;

import com.lailcs.common.ApiException;
import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.ImageRow;
import com.lailcs.dto.ImageDtos;
import com.lailcs.dto.ImageDtos.ImageOut;
import com.lailcs.dto.ImageDtos.UploadFailure;
import com.lailcs.dto.ImageDtos.UploadResult;
import com.lailcs.repo.ImageRepository;
import com.lailcs.repo.TaskRepository;
import org.geotools.coverage.grid.GridCoverage2D;
import org.geotools.coverage.processing.Operations;
import org.geotools.gce.geotiff.GeoTiffReader;
import org.geotools.geometry.jts.JTS;
import org.geotools.referencing.CRS;
import org.locationtech.jts.geom.Envelope;
import org.geotools.api.referencing.crs.CoordinateReferenceSystem;
import org.geotools.api.referencing.operation.MathTransform;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import javax.imageio.ImageIO;
import javax.imageio.stream.FileImageInputStream;
import java.awt.image.BufferedImage;
import java.awt.image.Raster;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * 影像业务：上传、元数据读取、预览图生成、删除。
 *
 * <p>用 GeoTools 读 GeoTIFF（不用 GDAL，省掉本地库依赖）。预览图重投影到 EPSG:3857，
 * 因为前端 Leaflet 底图是 Web Mercator，直接把 4326 的图叠上去会错位。
 */
@Service
public class ImageService {

    private static final Logger log = LoggerFactory.getLogger(ImageService.class);

    /** 每切片 1024×1024 像素（契约 §4.3：patches_count = ceil(W/1024) * ceil(H/1024)）。 */
    public static final int PATCH_SIZE = 1024;

    private static final List<String> ALLOWED_SUFFIX = List.of(".tif", ".tiff");

    private final AppProperties props;
    private final ImageRepository images;
    private final TaskRepository tasks;
    private final TaskService taskService;
    private final com.lailcs.service.RadiometricNormalizer normalizer;

    public ImageService(AppProperties props, ImageRepository images, TaskRepository tasks,
                        TaskService taskService, com.lailcs.service.RadiometricNormalizer normalizer) {
        this.props = props;
        this.images = images;
        this.tasks = tasks;
        this.taskService = taskService;
        this.normalizer = normalizer;
    }

    /** GeoTIFF 元数据。 */
    public record Meta(int width, int height, String crs, double nativeResolution,
                       double minLon, double minLat, double maxLon, double maxLat,
                       int patchesCount, String capturedAt) {
    }

    /**
     * 预览结果：是否出图成功 + 可见波段平均亮度（0..1）。
     *
     * <p>亮度在预览抽样时顺手算出来，不额外扫一遍栅格。它唯一的用途是判断两期影像
     * 能不能直接比大小（变化监测的辐射可比性），所以用的是"拉伸上限归一化后的均值"，
     * 同一传感器、同一景的两期之间可比即可，不需要绝对辐射定标。</p>
     */
    public record PreviewResult(boolean ok, Double meanLuma) {
    }

    public static String previewUrl(UUID imageId) {
        return "/api/v1/images/" + imageId + "/preview";
    }

    public ImageOut toImageOut(ImageRow r) {
        List<Double> bbox = r.minLon() == null ? null
                : List.of(r.minLon(), r.minLat(), r.maxLon(), r.maxLat());
        return new ImageOut(r.id(), r.taskId(), r.filename(), r.sizeBytes(), r.width(), r.height(),
                r.crs(), ImageResolution.metersPerPixel(r), bbox, r.patchesCount(), r.capturedAt(),
                previewUrl(r.id()), r.createdAt(), r.meanLuma(), r.harmonized(),
                r.radiometryMethod(), r.radiometryReference());
    }

    public List<ImageRow> list(UUID taskId) {
        return images.listByTask(taskId);
    }

    public ImageRow get(UUID imageId) {
        return images.findById(imageId).orElseThrow(() -> ApiException.notFound("影像"));
    }

    /**
     * 上传多张影像：逐文件处理，单个失败不影响其他（契约 §4.3 的部分成功语义）。
     * 整体性错误（数量超限）直接抛 400。
     */
    public UploadResult upload(UUID taskId, List<MultipartFile> files) throws IOException {
        List<ImageRow> existing = images.listByTask(taskId);
        if (files == null || files.isEmpty()) {
            throw ApiException.validationError("请选择要上传的影像", null);
        }
        if (existing.size() + files.size() > props.getMaxImagesPerTask()) {
            throw ApiException.imageLimitExceeded(props.getMaxImagesPerTask());
        }

        Path dir = Path.of(props.getUploadDir(), taskId.toString());
        Files.createDirectories(dir);
        Path previewDir = Path.of(props.getPreviewDir(), taskId.toString());
        Files.createDirectories(previewDir);

        List<ImageOut> uploaded = new ArrayList<>();
        List<UploadFailure> failed = new ArrayList<>();
        List<String> names = new ArrayList<>(existing.stream().map(ImageRow::filename).toList());

        for (MultipartFile file : files) {
            String original = file.getOriginalFilename() == null ? "upload.tif" : file.getOriginalFilename();
            String lower = original.toLowerCase(Locale.ROOT);
            if (ALLOWED_SUFFIX.stream().noneMatch(lower::endsWith)) {
                failed.add(new UploadFailure(original, "IMAGE_FORMAT_INVALID", "仅支持 GeoTIFF（.tif/.tiff）"));
                continue;
            }
            long limit = (long) props.getMaxUploadMb() * 1024 * 1024;
            if (file.getSize() > limit) {
                failed.add(new UploadFailure(original, "IMAGE_TOO_LARGE",
                        "单个影像不能超过 " + props.getMaxUploadMb() + " MB"));
                continue;
            }

            UUID imageId = UUID.randomUUID();
            String safeName = uniqueName(names, original);
            Path target = dir.resolve(safeName);
            Path preview = null;
            try {
                save(file, target);
                names.add(safeName);

                // 内容指纹去重：同一景影像重复上传会让面积被算两遍，必须在入库前拦住
                String sha256 = sha256(target);
                var duplicate = images.findBySha256(taskId, sha256);
                if (duplicate.isPresent()) {
                    Files.deleteIfExists(target);
                    failed.add(new UploadFailure(original, "IMAGE_DUPLICATE",
                            "该影像已上传过（与「" + duplicate.get().filename() + "」内容相同）"));
                    continue;
                }

                Meta meta = readMeta(target.toFile());

                preview = previewDir.resolve(imageId + ".png");
                PreviewResult previewResult = makePreview(target.toFile(), preview.toFile());
                if (!previewResult.ok()) {
                    log.warn("预览图生成失败（不阻断上传）: {}", target);
                    preview = null;
                }

                String wkt = "SRID=4326;POLYGON((" + meta.minLon() + " " + meta.minLat() + ","
                        + meta.maxLon() + " " + meta.minLat() + ","
                        + meta.maxLon() + " " + meta.maxLat() + ","
                        + meta.minLon() + " " + meta.maxLat() + ","
                        + meta.minLon() + " " + meta.minLat() + "))";
                images.insert(imageId, taskId, safeName, target.toString(),
                        preview == null ? null : preview.toString(), file.getSize(),
                        meta.width(), meta.height(), meta.crs(), meta.nativeResolution(),
                        wkt, meta.patchesCount(), meta.capturedAt(), sha256, previewResult.meanLuma());
                uploaded.add(toImageOut(images.findById(imageId).orElseThrow()));
            } catch (ApiException e) {
                // 单文件失败：删掉半成品，继续下一个
                Files.deleteIfExists(target);
                failed.add(new UploadFailure(original, e.getCode(), e.getMessage()));
            } catch (org.springframework.dao.DataIntegrityViolationException e) {
                // 并发上传同一文件时唯一索引兜底：两个请求同时通过上面的查重，只有一条能入库
                Files.deleteIfExists(target);
                failed.add(new UploadFailure(original, "IMAGE_DUPLICATE", "该影像已上传过（内容重复）"));
            } catch (Exception e) {
                Files.deleteIfExists(target);
                if (preview != null) {
                    Files.deleteIfExists(preview);
                }
                log.warn("上传影像失败 {}: {}", original, e.toString());
                failed.add(new UploadFailure(original, "IMAGE_FORMAT_INVALID", "无法解析该 GeoTIFF"));
            }
        }

        if (!uploaded.isEmpty()) {
            tasks.refreshBbox(taskId);
            var task = tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务"));
            if (com.lailcs.common.TaskState.PENDING.equals(task.status())) {
                taskService.transition(task, com.lailcs.common.TaskState.UPLOADING);
            }
        }
        return new UploadResult(uploaded, failed);
    }

    /**
     * 像素级辐射归一化：把本任务所有影像的亮度分布对齐到参考期任务的第一张影像。
     *
     * <p>放在"分析之前"做，而不是分析之后：归一化要改的是模型看到的像素，只有重跑推理，
     * 图斑和面积才会跟着更新。状态门用的是 upload 动作（pending/uploading/failed 允许，
     * reviewing 之后禁止），避免在已有审核结论的版本上偷偷换掉底图。</p>
     *
     * <p>实现上替换 images.file_path 而不是新增一行：推理会把任务下的每张影像都跑一遍，
     * 留两份会让图斑重复两次。原图在写库成功后删除，失败时原文件仍然有效。</p>
     */
    public ImageDtos.HarmonizeResult harmonize(UUID taskId, UUID referenceTaskId, String method) throws IOException {
        var task = tasks.findById(taskId).orElseThrow(() -> ApiException.notFound("任务"));
        com.lailcs.common.TaskState.ensureAction(task, "upload");
        if (taskId.equals(referenceTaskId)) {
            throw ApiException.validationError("参考期不能与当前任务相同", null);
        }
        List<ImageRow> target = images.listByTask(taskId);
        if (target.isEmpty()) {
            throw ApiException.validationError("请先上传需要归一化的影像", null);
        }
        List<ImageRow> reference = images.listByTask(referenceTaskId);
        if (reference.isEmpty()) {
            throw ApiException.validationError("参考期任务还没有影像，无法作为亮度基准", null);
        }

        Path dir = Path.of(props.getUploadDir(), taskId.toString());
        Path previewDir = Path.of(props.getPreviewDir(), taskId.toString());
        Files.createDirectories(dir);
        Files.createDirectories(previewDir);

        double gainSum = 0;
        double offsetSum = 0;
        List<ImageOut> out = new ArrayList<>();
        String appliedMethod = method == null || method.isBlank() ? "histogram_match" : method;
        for (ImageRow image : target) {
            Path harmonized = dir.resolve(image.id() + "-harmonized.tif");
            var result = normalizer.harmonize(new java.io.File(image.filePath()),
                    new java.io.File(reference.get(0).filePath()), harmonized);
            String sha = sha256(harmonized);
            Path preview = previewDir.resolve(image.id() + ".png");
            PreviewResult previewResult = makePreview(harmonized.toFile(), preview.toFile());
            images.updateRaster(image.id(), harmonized.toString(), sha, previewResult.meanLuma(),
                    referenceTaskId, appliedMethod);
            // 库记录已指向新文件，原图可以删了（删不掉也不影响正确性，最多占磁盘）
            deleteWithRetry(Path.of(image.filePath()));
            gainSum += result.gain();
            offsetSum += result.offset();
            out.add(toImageOut(images.findById(image.id()).orElseThrow()));
        }
        tasks.refreshBbox(taskId);
        return new ImageDtos.HarmonizeResult(out, appliedMethod,
                round4(gainSum / target.size()), round4(offsetSum / target.size()),
                referenceTaskId, target.size());
    }

    private static double round4(double v) {
        return Math.round(v * 10000d) / 10000d;
    }
    public void delete(UUID imageId) {
        ImageRow row = get(imageId);
        images.delete(imageId);
        // 先删库记录再删文件：Windows 上文件可能仍被别的线程/进程短暂占用（例如刚生成的预览），
        // 此时不能让 DELETE 接口 500——记录已删，文件残留最多占点磁盘，下次同任务上传时会被同序号覆盖。
        deleteWithRetry(Path.of(row.filePath()));
        if (row.previewPath() != null) {
            deleteWithRetry(Path.of(row.previewPath()));
        }
        long left = tasks.countImages(row.taskId());
        if (left == 0) {
            tasks.clearBbox(row.taskId());
            var task = tasks.findById(row.taskId()).orElse(null);
            if (task != null && (com.lailcs.common.TaskState.UPLOADING.equals(task.status())
                    || com.lailcs.common.TaskState.FAILED.equals(task.status()))) {
                taskService.transition(task, com.lailcs.common.TaskState.PENDING);
            }
        } else {
            tasks.refreshBbox(row.taskId());
        }
    }

    /**
     * 删除文件，失败重试几次。Windows 上刚写完的文件可能还残留句柄（杀毒/索引/GeoTools 缓存），
     * 直接删会抛 FileSystemException；重试几次通常就过了，仍失败只记日志不抛。
     */
    private void deleteWithRetry(Path path) {
        for (int attempt = 1; attempt <= 5; attempt++) {
            try {
                Files.deleteIfExists(path);
                return;
            } catch (IOException e) {
                if (attempt == 5) {
                    log.warn("删除文件失败（已重试 5 次，可能仍被占用）{}: {}", path, e.toString());
                    return;
                }
                try {
                    Thread.sleep(50L * attempt);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
    }

    // ---------------- GeoTIFF ----------------

    public Meta readMeta(File file) {
        GeoTiffReader reader = null;
        GridCoverage2D coverage = null;
        FileImageInputStream input = null;
        try {
            input = new FileImageInputStream(file);
            reader = new GeoTiffReader(input);
            coverage = reader.read(null);
            CoordinateReferenceSystem crs = coverage.getCoordinateReferenceSystem();
            if (crs == null) {
                throw new ApiException(400, "IMAGE_NO_CRS", "影像缺少坐标系（CRS），无法定位");
            }
            String crsText = crsCode(crs);

            var env = coverage.getEnvelope2D();
            int width = coverage.getRenderedImage().getWidth();
            int height = coverage.getRenderedImage().getHeight();

            CoordinateReferenceSystem wgs84 = CRS.decode("EPSG:4326", true);
            MathTransform toWgs = CRS.findMathTransform(crs, wgs84, true);
            Envelope env4326 = JTS.transform(env, toWgs);

            double resX = env.getSpan(0) / Math.max(1, width);
            double resY = env.getSpan(1) / Math.max(1, height);
            double res = Math.max(Math.abs(resX), Math.abs(resY));

            int patches = (int) (Math.ceil(width / (double) PATCH_SIZE) * Math.ceil(height / (double) PATCH_SIZE));
            return new Meta(width, height, crsText, res,
                    env4326.getMinX(), env4326.getMinY(), env4326.getMaxX(), env4326.getMaxY(),
                    patches, readCapturedAt(file));
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException(400, "IMAGE_FORMAT_INVALID", "无法解析该 GeoTIFF：" + e.getMessage());
        } finally {
            if (coverage != null) {
                try {
                    coverage.dispose(true);
                } catch (Exception ignore) {
                    // 释放失败不影响元数据结果
                }
            }
            closeTiff(reader, input);
        }
    }

    /** 预览图：重投影到 EPSG:3857，最长边压到 2048，2%–98% 拉伸成 8 位 RGBA（nodata 透明）。 */
    public PreviewResult makePreview(File src, File out) {
        GeoTiffReader reader = null;
        GridCoverage2D coverage = null;
        GridCoverage2D warped = null;
        FileImageInputStream input = null;
        try {
            input = new FileImageInputStream(src);
            reader = new GeoTiffReader(input);
            coverage = reader.read(null);
            warped = coverage;
            try {
                CoordinateReferenceSystem mercator = CRS.decode("EPSG:3857", true);
                if (!CRS.equalsIgnoreMetadata(coverage.getCoordinateReferenceSystem(), mercator)) {
                    warped = (GridCoverage2D) Operations.DEFAULT.resample(coverage, mercator);
                }
            } catch (Exception e) {
                log.warn("重投影到 3857 失败，按原投影出图: {}", e.toString());
            }

            Raster raster = warped.getRenderedImage().getData();
            int w = raster.getWidth();
            int h = raster.getHeight();
            int bands = Math.min(raster.getNumBands(), 3);

            // 2%–98% 拉伸：抽样建直方图，避免全图统计拖慢
            int samples = 0;
            int stepX = Math.max(1, w / 512);
            int stepY = Math.max(1, h / 512);
            int maxVal = 0;
            long[] bandSum = new long[3];
            for (int y = 0; y < h; y += stepY) {
                for (int x = 0; x < w; x += stepX) {
                    for (int b = 0; b < bands; b++) {
                        int v = raster.getSample(x, y, b);
                        bandSum[b] += v;
                        maxVal = Math.max(maxVal, v);
                    }
                    samples++;
                }
            }
            maxVal = Math.max(1, maxVal);
            int[] hist = new int[maxVal + 1];
            for (int y = 0; y < h; y += stepY) {
                for (int x = 0; x < w; x += stepX) {
                    int v = raster.getSample(x, y, 0);
                    hist[Math.min(v, maxVal)]++;
                }
            }
            int lo = percentile(hist, samples, 0.02);
            int hi = percentile(hist, samples, 0.98);
            if (hi <= lo) {
                hi = lo + 1;
            }

            // 平均亮度：三波段均值 / 拉伸上限（hi 是稳健上限，比 maxVal 抗噪点）
            Double meanLuma = null;
            if (samples > 0 && hi > 0) {
                double r = (double) bandSum[0] / samples;
                double g = bands >= 3 ? (double) bandSum[1] / samples : r;
                double b = bands >= 3 ? (double) bandSum[2] / samples : r;
                meanLuma = Math.max(0.0, Math.min(1.0, ((r + g + b) / 3.0) / hi));
            }

            double scale = Math.min(1.0, 2048.0 / Math.max(w, h));
            int outW = Math.max(1, (int) Math.round(w * scale));
            int outH = Math.max(1, (int) Math.round(h * scale));

            BufferedImage img = new BufferedImage(outW, outH, BufferedImage.TYPE_INT_ARGB);
            int sx = Math.max(1, w / outW);
            int sy = Math.max(1, h / outH);
            for (int y = 0; y < outH; y++) {
                for (int x = 0; x < outW; x++) {
                    int px = Math.min(w - 1, x * sx);
                    int py = Math.min(h - 1, y * sy);
                    int r = raster.getSample(px, py, 0);
                    int g = bands >= 3 ? raster.getSample(px, py, 1) : r;
                    int b = bands >= 3 ? raster.getSample(px, py, 2) : r;
                    if (r == 0 && g == 0 && b == 0) {
                        img.setRGB(x, y, 0x00000000);   // nodata / 全黑当透明
                        continue;
                    }
                    int rr = clamp((r - lo) * 255 / (hi - lo));
                    int gg = clamp((g - lo) * 255 / (hi - lo));
                    int bb = clamp((b - lo) * 255 / (hi - lo));
                    img.setRGB(x, y, 0xFF000000 | (rr << 16) | (gg << 8) | bb);
                }
            }
            Files.createDirectories(out.toPath().getParent());
            boolean written = ImageIO.write(img, "png", out);
            return new PreviewResult(written, meanLuma);
        } catch (Exception e) {
            log.warn("生成预览失败 {}: {}", src, e.toString());
            return new PreviewResult(false, null);
        } finally {
            // 同上：先释放重投影产物，再释放原始 coverage，最后 dispose reader，否则 .tif 句柄会残留
            if (warped != null && warped != coverage) {
                try {
                    warped.dispose(true);
                } catch (Exception ignore) {
                    // ignore
                }
            }
            if (coverage != null) {
                try {
                    coverage.dispose(true);
                } catch (Exception ignore) {
                    // ignore
                }
            }
            closeTiff(reader, input);
        }
    }

    private void closeTiff(GeoTiffReader reader, FileImageInputStream input) {
        // Keep the stream open until the lazy coverages and reader have both been disposed.
        // GeoTiffReader(File) can leave its internally owned handle open on Windows.
        try {
            if (reader != null) {
                reader.dispose();
            }
        } finally {
            if (input != null) {
                try {
                    input.close();
                } catch (IOException e) {
                    log.debug("关闭 GeoTIFF 文件流时发生异常", e);
                }
            }
        }
    }

    private static int percentile(int[] hist, int total, double p) {
        int target = (int) Math.round(total * p);
        int acc = 0;
        for (int i = 0; i < hist.length; i++) {
            acc += hist[i];
            if (acc >= target) {
                return i;
            }
        }
        return hist.length - 1;
    }

    private static int clamp(int v) {
        return Math.max(0, Math.min(255, v));
    }

    private static int widthOf(GridCoverage2D coverage) {
        return coverage.getRenderedImage().getWidth();
    }

    private static int heightOf(GridCoverage2D coverage) {
        return coverage.getRenderedImage().getHeight();
    }

    /** CRS → "EPSG:32650" 这种短码；查不到就退回 WKT。 */
    private String crsCode(CoordinateReferenceSystem crs) {
        try {
            Integer code = CRS.lookupEpsgCode(crs, true);
            if (code != null) {
                return "EPSG:" + code;
            }
        } catch (Exception ignored) {
            // 忽略，退回 WKT
        }
        return crs.toWKT();
    }

    /** TIFF 的 DateTime 标签（"2024:03:12 10:20:30"）；没有就返回 null。 */
    private String readCapturedAt(File file) {
        javax.imageio.ImageReader reader = null;
        try {
            var it = javax.imageio.ImageIO.getImageReadersByFormatName("tiff");
            if (!it.hasNext()) {
                return null;
            }
            reader = it.next();
            try (var iis = javax.imageio.ImageIO.createImageInputStream(file)) {
                reader.setInput(iis, true);
                javax.imageio.metadata.IIOMetadata md = reader.getImageMetadata(0);
                org.w3c.dom.Node root = md.getAsTree(md.getNativeMetadataFormatName());
                // TIFFField 306 = DateTime；树结构随 JDK 实现有差异，所以自己递归找
                return findTiffField(root, "306");
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (reader != null) {
                reader.dispose();
            }
        }
    }

    private static String findTiffField(org.w3c.dom.Node node, String number) {
        if (node == null) {
            return null;
        }
        var attrs = node.getAttributes();
        if (attrs != null) {
            var n = attrs.getNamedItem("number");
            if (n != null && number.equals(n.getNodeValue())) {
                String text = node.getTextContent();
                return text == null ? null : text.trim();
            }
        }
        for (org.w3c.dom.Node c = node.getFirstChild(); c != null; c = c.getNextSibling()) {
            String found = findTiffField(c, number);
            if (found != null) {
                return found;
            }
        }
        return null;
    }

    private static String uniqueName(List<String> used, String original) {
        if (!used.contains(original)) {
            return original;
        }
        int dot = original.lastIndexOf('.');
        String base = dot > 0 ? original.substring(0, dot) : original;
        String ext = dot > 0 ? original.substring(dot) : "";
        int i = 1;
        String candidate = base + "_" + i + ext;
        while (used.contains(candidate)) {
            i++;
            candidate = base + "_" + i + ext;
        }
        return candidate;
    }

    /** 1MB 分块落盘，避免大文件整块读进内存（Python 版踩过的坑）。 */
    private void save(MultipartFile file, Path target) throws IOException {
        try (InputStream in = file.getInputStream()) {
            Files.copy(in, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        }
    }

    /**
     * 文件内容指纹（SHA-256 十六进制）。
     *
     * <p>按 1MB 缓冲流式读，200MB 影像也只占 1MB 内存；用于"同一景影像被重复上传"的拦截，
     * 指纹落在 {@code images.sha256} 上并有 {@code uq_images_task_sha} 唯一索引兜底。</p>
     */
    private static String sha256(Path file) throws IOException {
        java.security.MessageDigest digest;
        try {
            digest = java.security.MessageDigest.getInstance("SHA-256");
        } catch (java.security.NoSuchAlgorithmException e) {
            // JDK 必须提供 SHA-256；真到了这里说明运行环境被裁过，直接按 IO 错误处理
            throw new IOException("当前运行环境不支持 SHA-256", e);
        }
        try (var in = new java.security.DigestInputStream(Files.newInputStream(file), digest)) {
            byte[] buf = new byte[1024 * 1024];
            while (in.read(buf) != -1) {
                // 只读不处理，摘要由 DigestInputStream 累积
            }
        }
        byte[] bytes = digest.digest();
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >> 4) & 0xF, 16)).append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }
}
