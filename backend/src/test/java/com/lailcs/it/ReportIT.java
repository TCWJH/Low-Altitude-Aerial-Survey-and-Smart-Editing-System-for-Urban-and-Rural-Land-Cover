package com.lailcs.it;

import com.fasterxml.jackson.databind.JsonNode;
import com.lowagie.text.pdf.PdfReader;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

import javax.imageio.ImageIO;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * PDF 报告（契约 §4.7）：中文不能是方块、地图截图必须出现在 PDF 里。
 * 中文方块是"STSong-Light 只写字体名不嵌字体"的典型故障，所以这里检查 PDF 里确实有嵌入字体流。
 */
class ReportIT extends IntegrationTestBase {

    private static final String SQUARE = "{\"type\":\"Polygon\",\"coordinates\":["
            + "[[120.0,30.0],[120.01,30.0],[120.01,30.01],[120.0,30.01],[120.0,30.0]]]}";

    private String token;
    private String taskId;

    @BeforeEach
    void prepare() {
        token = login(ADMIN, ADMIN_PWD);
        taskId = createTask(token, "报告用例");
        uploadTif(token, taskId);
        forceStatus(taskId, "reviewing");
        Map<String, Object> body = new HashMap<>();
        body.put("base_version", 0);
        body.put("class_id", 2);
        body.put("geometry", parse(SQUARE));
        assertEquals(201, post("/api/v1/tasks/" + taskId + "/polygons", body, token).getStatusCode().value());
    }

    private static String tinyPngBase64() throws Exception {
        BufferedImage img = new BufferedImage(40, 24, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = img.createGraphics();
        g.setColor(new Color(30, 136, 229));
        g.fillRect(0, 0, 40, 24);
        g.dispose();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(img, "png", out);
        return Base64.getEncoder().encodeToString(out.toByteArray());
    }

    @Test
    @DisplayName("生成报告 → ready + download_url；下载得到 PDF，内嵌中文字体与地图截图")
    void generateAndDownload() throws Exception {
        Map<String, Object> body = new HashMap<>();
        body.put("version", 1);
        body.put("map_snapshot", "data:image/png;base64," + tinyPngBase64());

        ResponseEntity<String> created = post("/api/v1/tasks/" + taskId + "/report", body, token);
        assertEquals(202, created.getStatusCode().value(), created.getBody());
        JsonNode report = parse(created.getBody());
        String reportId = report.path("id").asText();
        assertTrue(!reportId.isBlank(), created.getBody());
        // 实现是同步生成，所以这里应该已经 ready
        assertEquals("ready", report.path("status").asText(), created.getBody());
        assertTrue(report.path("download_url").asText().contains("/report/" + reportId + "?download=1"));

        ResponseEntity<byte[]> pdf = getBytes("/api/v1/tasks/" + taskId + "/report/" + reportId + "?download=1", token);
        assertEquals(200, pdf.getStatusCode().value());
        assertEquals(MediaType.APPLICATION_PDF, pdf.getHeaders().getContentType());
        String raw = new String(pdf.getBody(), java.nio.charset.StandardCharsets.ISO_8859_1);
        assertTrue(raw.startsWith("%PDF"), "必须是 PDF");
        // 嵌入字体：TrueType/OpenType 会以 FontFile2/FontFile3 出现；缺失则中文在阅读器里是方块
        assertTrue(raw.contains("/FontFile2") || raw.contains("/FontFile3"), "PDF 必须内嵌中文字体");
        assertTrue(java.util.regex.Pattern.compile("/BaseFont\\s*/NotoSansSC-Regular-Identity-H\\b")
                .matcher(raw).find(), "中文 CFF 字体须完整嵌入，以保留调查报告的汉字笔画");
        // 地图截图：一页里至少有一个图像 XObject
        assertTrue(raw.contains("/Subtype /Image") || raw.contains("/Subtype/Image"), "PDF 必须包含地图截图");
        PdfReader reader = new PdfReader(pdf.getBody());
        try {
            assertEquals(1, reader.getNumberOfPages(), "带地图的单影像报告应保留一整页分类表");
        } finally {
            reader.close();
        }
    }

    @Test
    @DisplayName("未 ready 前 download=1 返回 404（不存在即不可下载）")
    void unknownReport() {
        ResponseEntity<String> resp = get("/api/v1/tasks/" + taskId
                + "/report/11111111-1111-1111-1111-111111111111?download=1", token);
        assertEquals(404, resp.getStatusCode().value(), resp.getBody());
    }

    @Test
    @DisplayName("非 reviewing/done 的任务不能出报告（409）")
    void stateGate() {
        forceStatus(taskId, "uploading");
        Map<String, Object> body = new HashMap<>();
        body.put("version", 1);
        ResponseEntity<String> resp = post("/api/v1/tasks/" + taskId + "/report", body, token);
        assertEquals(409, resp.getStatusCode().value(), resp.getBody());
    }
}
