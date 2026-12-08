package com.lailcs.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.lailcs.common.ApiException;
import com.lailcs.common.Classes;
import com.lailcs.config.AppProperties;
import com.lailcs.domain.Rows.ImageRow;
import com.lailcs.domain.Rows.TaskRow;
import com.lailcs.dto.StatsDtos.ReportOut;
import com.lailcs.repo.ImageRepository;
import com.lailcs.repo.StatsRepository;
import com.lailcs.repo.StatsRepository.StatsRow;
import com.lowagie.text.Document;
import com.lowagie.text.Element;
import com.lowagie.text.Font;
import com.lowagie.text.PageSize;
import com.lowagie.text.Paragraph;
import com.lowagie.text.Phrase;
import com.lowagie.text.pdf.BaseFont;
import com.lowagie.text.pdf.ColumnText;
import com.lowagie.text.pdf.PdfPCell;
import com.lowagie.text.pdf.PdfPTable;
import com.lowagie.text.pdf.PdfPageEventHelper;
import com.lowagie.text.pdf.PdfWriter;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.format.DateTimeFormatter;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * PDF 报告。
 *
 * <p>报告状态不建表：一次报告就是"一个文件 + 一个 Redis 键"，7 天后自动过期
 * （契约 §4.7 的 Report 数据结构决定了它不需要参与版本/审计）。
 *
 * <p>报告内嵌中文字体，浏览器与离线阅读器均可使用。
 */
@Service
public class ReportService {

    private static final Logger log = LoggerFactory.getLogger(ReportService.class);
    private static final String KEY = "report:";
    /** 打包在 jar 里的中文字体，见 resources/fonts/。 */
    private static final String CJK_FONT_RESOURCE = "/fonts/NotoSansSC-Regular.otf";

    private final StringRedisTemplate redis;
    private final StatsRepository stats;
    private final ImageRepository images;
    private final AppProperties props;
    private final ObjectMapper json;

    public ReportService(StringRedisTemplate redis, StatsRepository stats, ImageRepository images,
                         AppProperties props, ObjectMapper json) {
        this.redis = redis;
        this.stats = stats;
        this.images = images;
        this.props = props;
        this.json = json;
    }

    public ReportOut create(TaskRow task, int version, String mapSnapshot) {
        UUID reportId = UUID.randomUUID();
        ObjectNode node = json.createObjectNode();
        node.put("id", reportId.toString());
        node.put("task_id", task.id().toString());
        node.put("version", version);
        node.put("status", "pending");
        node.put("created_at", java.time.OffsetDateTime.now().toString());
        store(reportId, node);
        // 同步生成报告，下载时复用同一份 PDF。
        try {
            Path file = path(reportId);
            Files.createDirectories(file.getParent());
            buildPdf(task, version, file, mapSnapshot);
            node.put("status", "ready");
            node.put("download_url", "/api/v1/tasks/" + task.id() + "/report/" + reportId + "?download=1");
            store(reportId, node);
        } catch (Exception e) {
            log.error("生成报告失败 report={}", reportId, e);
            node.put("status", "failed");
            node.put("error", String.valueOf(e.getMessage()));
            store(reportId, node);
        }
        return read(reportId);
    }

    public ReportOut get(UUID reportId) {
        return read(reportId);
    }

    public Path path(UUID reportId) {
        return Path.of(props.getReportDir(), reportId + ".pdf");
    }

    private ReportOut read(UUID reportId) {
        String text = redis.opsForValue().get(KEY + reportId);
        if (text == null) {
            throw ApiException.notFound("报告");
        }
        try {
            JsonNode node = json.readTree(text);
            return new ReportOut(reportId, UUID.fromString(node.path("task_id").asText()),
                    node.path("version").asInt(), node.path("status").asText(),
                    node.hasNonNull("download_url") ? node.path("download_url").asText() : null,
                    node.hasNonNull("error") ? node.path("error").asText() : null,
                    java.time.OffsetDateTime.parse(node.path("created_at").asText()));
        } catch (Exception e) {
            throw ApiException.internalError();
        }
    }

    private void store(UUID reportId, ObjectNode node) {
        redis.opsForValue().set(KEY + reportId, node.toString(), Duration.ofDays(7));
    }

    // ---------------- PDF ----------------

    @Transactional(readOnly = true)
    public void buildPdf(TaskRow task, int version, Path out, String mapSnapshot) throws Exception {
        try (var stream = new FileOutputStream(out.toFile())) {
            writePdf(task, version, stream, mapSnapshot);
        }
    }

    void writePdf(TaskRow task, int version, java.io.OutputStream out, String mapSnapshot) throws Exception {
        Font title = font(18, Font.BOLD);
        Font body = font(11, Font.NORMAL);
        Font head = font(11, Font.BOLD);

        Document doc = new Document(PageSize.A4, 48, 48, 54, 48);
        PdfWriter writer = PdfWriter.getInstance(doc, out);
        Font footer = font(9, Font.NORMAL);
        writer.setPageEvent(new PdfPageEventHelper() {
            @Override
            public void onEndPage(PdfWriter pageWriter, Document page) {
                ColumnText.showTextAligned(pageWriter.getDirectContent(), Element.ALIGN_CENTER,
                        new Phrase("第 " + pageWriter.getPageNumber() + " 页", footer),
                        page.getPageSize().getWidth() / 2, page.bottomMargin() / 2, 0);
            }
        });
        doc.open();
        Paragraph p = new Paragraph("地表覆盖调查报告", title);
        p.setAlignment(Element.ALIGN_CENTER);
        p.setSpacingAfter(12);
        doc.add(p);

        PdfPTable info = new PdfPTable(new float[]{1.2f, 2.8f});
        info.setWidthPercentage(100);
        addRow(info, "任务名称", task.name(), head, body);
        addRow(info, "任务 ID", task.id().toString(), head, body);
        addRow(info, "版本", "v" + version, head, body);
        addRow(info, "任务当前状态", switch (task.status()) {
            case "reviewing" -> "待审核";
            case "done" -> "已完成";
            default -> task.status();
        }, head, body);
        addRow(info, "生成时间", java.time.OffsetDateTime.now().format(
                DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss XXX")), head, body);
        doc.add(info);

        // 地图截图（选填）：前端把当前地图 canvas 转 base64 PNG 传进来，直接嵌进报告
        byte[] snapshot = decodeSnapshot(mapSnapshot);
        if (snapshot != null) {
            try {
                com.lowagie.text.Image img = com.lowagie.text.Image.getInstance(snapshot);
                img.scaleToFit(doc.right() - doc.left(), 210);
                img.setAlignment(Element.ALIGN_CENTER);
                Paragraph mapCaption = new Paragraph(16, "调查区域示意图", head);
                mapCaption.setSpacingBefore(10);
                mapCaption.setSpacingAfter(6);
                doc.add(mapCaption);
                doc.add(img);
            } catch (Exception e) {
                log.warn("地图截图解析失败，忽略该图: {}", e.toString());
            }
        }

        List<ImageRow> imgs = images.listByTask(task.id());
        PdfPTable imageTable = new PdfPTable(new float[]{2.6f, 1.1f, 1.25f, 1.05f});
        imageTable.setWidthPercentage(100);
        imageTable.setSpacingBefore(12);
        imageTable.addCell(sectionHeading(4, new Paragraph(16, "影像清单（" + imgs.size() + " 张）", head)));
        for (String h : new String[]{"文件名", "尺寸", "坐标系", "分辨率 m/px"}) {
            imageTable.addCell(cell(h, head));
        }
        imageTable.setHeaderRows(2);
        if (imgs.isEmpty()) {
            PdfPCell empty = cell("暂无影像", body);
            empty.setColspan(4);
            imageTable.addCell(empty);
        }
        for (ImageRow img : imgs) {
            imageTable.addCell(cell(img.filename(), body));
            imageTable.addCell(cell(img.width() + "×" + img.height(), body));
            imageTable.addCell(cell(img.crs(), body));
            Double resolution = ImageResolution.metersPerPixel(img);
            imageTable.addCell(cell(resolution == null ? "-"
                    : String.format(Locale.ROOT, resolution < .001 ? "%.2e" : "%.3f", resolution), body));
        }
        doc.add(imageTable);

        List<StatsRow> rows = stats.recalc(task.id(), version, null, null);
        double total = rows.stream().mapToDouble(StatsRow::areaM2).sum();
        PdfPTable statTable = new PdfPTable(new float[]{1.1f, 1.9f, 1.5f, 1.3f, 1.0f});
        statTable.setWidthPercentage(100);
        statTable.setSpacingBefore(12);
        statTable.setKeepTogether(true);
        statTable.addCell(sectionHeading(5,
                new Paragraph(16, "分类图斑面积（合计 " + String.format(Locale.ROOT, "%.2f", total) + " m²）", head),
                new Paragraph(16, "占比按各类图斑面积之和计算。调查边界内的覆盖率请查看范围质检。", body)));
        for (String h : new String[]{"class_id", "类别", "面积 m²", "面积 亩", "占比"}) {
            statTable.addCell(cell(h, head));
        }
        statTable.setHeaderRows(2);
        for (StatsRow row : rows) {
            statTable.addCell(cell(String.valueOf(row.classId()), body));
            statTable.addCell(cell(Classes.cnName(row.classId()), body));
            statTable.addCell(cell(String.format(Locale.ROOT, "%.2f", row.areaM2()), body));
            statTable.addCell(cell(String.format(Locale.ROOT, "%.2f", row.areaMu()), body));
            statTable.addCell(cell(total <= 0 ? "0%" : String.format(Locale.ROOT, "%.1f%%", row.areaM2() / total * 100), body));
        }
        doc.add(statTable);
        doc.close();
    }

    /**
     * 解析前端传来的地图截图：接受纯 base64，也接受 data:image/png;base64,xxx 形式。
     * 空值返回 null（契约 §4.7 里 map_snapshot 是选填）。
     */
    private static byte[] decodeSnapshot(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String text = raw.trim();
        int comma = text.indexOf(',');
        if (text.startsWith("data:") && comma > 0) {
            text = text.substring(comma + 1);
        }
        try {
            return java.util.Base64.getDecoder().decode(text);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private void addRow(PdfPTable table, String key, String value, Font head, Font body) {
        table.addCell(cell(key, head));
        table.addCell(cell(value == null ? "-" : value, body));
    }

    private PdfPCell sectionHeading(int columns, Paragraph... paragraphs) {
        PdfPCell cell = new PdfPCell();
        cell.setColspan(columns);
        cell.setBorder(PdfPCell.NO_BORDER);
        cell.setPadding(0);
        cell.setPaddingBottom(6);
        for (Paragraph paragraph : paragraphs) cell.addElement(paragraph);
        return cell;
    }

    private PdfPCell cell(String text, Font font) {
        PdfPCell cell = new PdfPCell(new Phrase(text == null ? "" : text, font));
        cell.setPadding(4);
        return cell;
    }

    /**
     * OpenPDF 的 Identity-H 编码以 glyph ID 写出字符。随包的 Noto Sans SC
     * 保留原字形，CFF charset 的 CID 已与 glyph ID 一一对齐，避免嵌入后中文缺字。
     */
    private Font font(float size, int style) {
        return new Font(cjkFont(), size, style);
    }

    private static volatile BaseFont cjkCache;

    private static BaseFont cjkFont() {
        BaseFont local = cjkCache;
        if (local != null) {
            return local;
        }
        synchronized (ReportService.class) {
            if (cjkCache != null) {
                return cjkCache;
            }
            try (InputStream in = ReportService.class.getResourceAsStream(CJK_FONT_RESOURCE)) {
                if (in == null) throw new java.io.IOException("缺少字体资源 " + CJK_FONT_RESOURCE);
                BaseFont loaded = BaseFont.createFont("NotoSansSC-Regular.otf", BaseFont.IDENTITY_H,
                        BaseFont.EMBEDDED, false, in.readAllBytes(), null);
                // OpenPDF 1.3 的 CFF 子集化会破坏部分汉字的笔画（例如“调”）。
                loaded.setSubset(false);
                cjkCache = loaded;
                return loaded;
            } catch (Exception e) {
                throw new IllegalStateException("无法加载调查报告所需的中文字体", e);
            }
        }
    }
}
