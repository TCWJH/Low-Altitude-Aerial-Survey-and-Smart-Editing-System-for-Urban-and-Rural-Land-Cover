package com.lailcs.security;

import com.lailcs.repo.AuditLogRepository;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 审计拦截器：把"谁在什么时候对什么做了什么、结果如何"落进 audit_logs。
 *
 * <p>只记录两类请求，避免把列表/轮询刷成噪声：</p>
 * <ul>
 *   <li>所有写操作（POST / PATCH / PUT / DELETE）；</li>
 *   <li>所有失败请求（状态码 ≥ 400）—— 特别是 403/409，这是排查越权与并发冲突的第一手证据。</li>
 * </ul>
 *
 * <p>审计写入失败绝不影响业务响应：这里全部包在 try/catch 里，只打日志。</p>
 */
@Component
public class AuditInterceptor implements HandlerInterceptor {

    private static final Logger log = LoggerFactory.getLogger(AuditInterceptor.class);
    private static final Pattern UUID_IN_PATH = Pattern.compile(
            "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    private final AuditLogRepository audit;

    /** 路径末段本身就是动词的清单：命中时动作名不再追加 HTTP 动词。 */
    private static final java.util.Set<String> ACTIONS = java.util.Set.of(
            "login", "logout", "refresh", "register", "me",
            "submit", "review", "approve", "reject",
            "restore", "archive", "unarchive", "cancel", "batch",
            "infer", "preview", "resolve", "dispatch", "upload", "purge");

    public AuditInterceptor(AuditLogRepository audit) {
        this.audit = audit;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception ex) {
        try {
            if (!(handler instanceof HandlerMethod)) {
                return;
            }
            String method = request.getMethod();
            int status = response.getStatus();
            boolean write = !"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)
                    && !"OPTIONS".equalsIgnoreCase(method);
            if (!write && status < 400) {
                return;
            }
            Object principal = request.getAttribute(AuthInterceptor.ATTR);
            String actorName = null;
            UUID actorId = null;
            if (principal instanceof AuthPrincipal p) {
                actorId = p.id();
                actorName = p.username();
            }
            String pattern = (String) request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
            String path = pattern == null ? request.getRequestURI() : pattern;
            String action = actionOf(request, method, path);
            UUID targetId = targetIdOf(pattern == null ? request.getRequestURI() : request.getRequestURI());
            String detail = (String) request.getAttribute(AuditContext.DETAIL);
            audit.insert(actorId, actorName, action, targetTypeOf(path), targetId, status,
                    clientIp(request), requestId(request), detail);
        } catch (RuntimeException e) {
            // 审计失败不能反噬业务：宁可少一条日志，也不能让用户的操作 500
            log.warn("写审计日志失败: {}", e.toString());
        }
    }

    /** 动作名：优先用 controller 显式声明的，否则把路径模板收敛成 资源.动词 的形式。 */
    private static String actionOf(HttpServletRequest request, String method, String path) {
        Object explicit = request.getAttribute(AuditContext.ACTION);
        if (explicit instanceof String s && !s.isBlank()) {
            return s;
        }
        String verb = switch (method.toUpperCase()) {
            case "POST" -> "create";
            case "PATCH", "PUT" -> "update";
            case "DELETE" -> "delete";
            default -> "read";
        };
        String clean = path.replaceAll("^/api/v1/?", "")
                .replaceAll("\\{[^}]+}", "")
                .replaceAll("//+", "/")
                .replaceAll("/$", "")
                .replace('/', '.');
        if (clean.isEmpty()) {
            clean = "root";
        }
        // 路径末段本身已经是动作名时不再追加 HTTP 动词：
        // tasks.review / auth.login / tasks.submit / polygons.batch / issues.resolve 这类读起来才像一句话，
        // 否则会得到 tasks.review.create 这种同义反复。
        String last = clean.substring(clean.lastIndexOf('.') + 1);
        if (ACTIONS.contains(last)) {
            return clean;
        }
        return clean.endsWith(verb) ? clean : clean + "." + verb;
    }

    private static String targetTypeOf(String path) {
        String clean = path.replaceAll("^/api/v1/?", "");
        int dot = clean.indexOf('/');
        String head = dot < 0 ? clean : clean.substring(0, dot);
        return switch (head) {
            case "tasks" -> "task";
            case "images" -> "image";
            case "polygons" -> "polygon";
            case "users" -> "user";
            case "auth" -> "auth";
            case "internal" -> "internal";
            default -> head;
        };
    }

    private static UUID targetIdOf(String uri) {
        Matcher m = UUID_IN_PATH.matcher(uri);
        UUID last = null;
        while (m.find()) {
            try {
                last = UUID.fromString(m.group());
            } catch (IllegalArgumentException ignored) {
                // 不是 UUID 就跳过
            }
        }
        return last;
    }

    private static String clientIp(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].trim();
        }
        return request.getRemoteAddr();
    }

    private static String requestId(HttpServletRequest request) {
        Object id = request.getAttribute("lailcs.requestId");
        return id == null ? request.getHeader("X-Request-ID") : id.toString();
    }

    /** 供 controller 埋点用：把"这次改了什么"挂到请求上，请求结束时由本拦截器落库。 */
    public static void detail(HttpServletRequest request, String json) {
        request.setAttribute(AuditContext.DETAIL, json);
    }

    /** 供 controller 埋点用：显式指定动作名（如 task.archive）。 */
    public static void action(HttpServletRequest request, String action) {
        request.setAttribute(AuditContext.ACTION, action);
    }
}
