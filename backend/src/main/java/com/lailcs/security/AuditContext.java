package com.lailcs.security;

/**
 * 审计上下文：controller 可以往 request 里塞一条"这次操作到底改了什么"的说明，
 * 由 {@link AuditInterceptor} 在请求结束时一并写进 audit_logs。
 *
 * <p>为什么不直接在 service 里写库：审计要记录"被拒绝的越权尝试"（403/409），
 * 那些请求在 service 里已经抛异常回滚了，只有拦截器能稳定拿到最终状态码。</p>
 */
public final class AuditContext {

    /** 请求属性名：详情 JSON（字符串），可为 null。 */
    public static final String DETAIL = "lailcs.audit.detail";

    /** 请求属性名：显式动作名，缺省时由拦截器按 method + 路径推导。 */
    public static final String ACTION = "lailcs.audit.action";

    private AuditContext() {
    }
}
