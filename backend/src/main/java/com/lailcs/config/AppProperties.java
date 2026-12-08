package com.lailcs.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

/**
 * 应用配置（全部来自环境变量，仓库内不允许出现任何密钥文件）。
 * 与 Python 版的 app/config.py 一一对应，键名保持一致，方便前端/运维对照。
 */
@ConfigurationProperties(prefix = "app")
public class AppProperties {

    private String jwtSecret = "dev-secret-change-me";
    private int accessTokenHours = 24;
    private int refreshTokenDays = 7;

    private String dataDir = "/data";
    private String uploadDir = "/data/uploads";
    private String previewDir = "/data/previews";
    private String resultDir = "/data/results";
    private String reportDir = "/data/reports";

    private int maxUploadMb = 200;
    private int maxImagesPerTask = 50;
    private boolean clipEnabled = false;

    private String internalToken = "dev-internal-token";
    private String inferenceUrl = "http://inference:8001";
    private String backendInternalUrl = "http://backend:8000";
    private String modelVariant = "mock";
    private String defaultModel = "loveda_convnext_base";
    private int inferTimeoutSeconds = 1800;

    private List<String> corsOrigins = List.of("*");

    public String getJwtSecret() { return jwtSecret; }
    public void setJwtSecret(String jwtSecret) { this.jwtSecret = jwtSecret; }
    public int getAccessTokenHours() { return accessTokenHours; }
    public void setAccessTokenHours(int accessTokenHours) { this.accessTokenHours = accessTokenHours; }
    public int getRefreshTokenDays() { return refreshTokenDays; }
    public void setRefreshTokenDays(int refreshTokenDays) { this.refreshTokenDays = refreshTokenDays; }
    public String getDataDir() { return dataDir; }
    public void setDataDir(String dataDir) { this.dataDir = dataDir; }
    public String getUploadDir() { return uploadDir; }
    public void setUploadDir(String uploadDir) { this.uploadDir = uploadDir; }
    public String getPreviewDir() { return previewDir; }
    public void setPreviewDir(String previewDir) { this.previewDir = previewDir; }
    public String getResultDir() { return resultDir; }
    public void setResultDir(String resultDir) { this.resultDir = resultDir; }
    public String getReportDir() { return reportDir; }
    public void setReportDir(String reportDir) { this.reportDir = reportDir; }
    public int getMaxUploadMb() { return maxUploadMb; }
    public void setMaxUploadMb(int maxUploadMb) { this.maxUploadMb = maxUploadMb; }
    public int getMaxImagesPerTask() { return maxImagesPerTask; }
    public void setMaxImagesPerTask(int maxImagesPerTask) { this.maxImagesPerTask = maxImagesPerTask; }
    public boolean isClipEnabled() { return clipEnabled; }
    public void setClipEnabled(boolean clipEnabled) { this.clipEnabled = clipEnabled; }
    public String getInternalToken() { return internalToken; }
    public void setInternalToken(String internalToken) { this.internalToken = internalToken; }
    public String getInferenceUrl() { return inferenceUrl; }
    public void setInferenceUrl(String inferenceUrl) { this.inferenceUrl = inferenceUrl; }
    public String getBackendInternalUrl() { return backendInternalUrl; }
    public void setBackendInternalUrl(String backendInternalUrl) { this.backendInternalUrl = backendInternalUrl; }
    public String getModelVariant() { return modelVariant; }
    public void setModelVariant(String modelVariant) { this.modelVariant = modelVariant; }
    public String getDefaultModel() { return defaultModel; }
    public void setDefaultModel(String defaultModel) { this.defaultModel = defaultModel; }
    public int getInferTimeoutSeconds() { return inferTimeoutSeconds; }
    public void setInferTimeoutSeconds(int inferTimeoutSeconds) { this.inferTimeoutSeconds = inferTimeoutSeconds; }
    public List<String> getCorsOrigins() { return corsOrigins; }
    public void setCorsOrigins(List<String> corsOrigins) { this.corsOrigins = corsOrigins; }
}
