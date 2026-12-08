package com.lailcs.common;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.UUID;

/**
 * 每个请求生成 request id，回写 X-Request-ID 响应头、放进 MDC（日志可追踪），
 * 同时挂到 request 属性上，供审计日志落库（audit_logs.request_id）。
 *
 * <p>契约 §1.4 的错误体不带 request_id 字段，所以只放响应头与审计表，不进 JSON。</p>
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RequestIdFilter extends OncePerRequestFilter {

    public static final String HEADER = "X-Request-ID";

    /** request 属性名：审计拦截器用它把日志和响应头对上。 */
    public static final String ATTRIBUTE = "lailcs.requestId";

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String rid = request.getHeader(HEADER);
        if (rid == null || rid.isBlank()) {
            rid = UUID.randomUUID().toString();
        }
        request.setAttribute(ATTRIBUTE, rid);
        MDC.put("requestId", rid);
        response.setHeader(HEADER, rid);
        try {
            chain.doFilter(request, response);
        } finally {
            MDC.remove("requestId");
        }
    }
}
