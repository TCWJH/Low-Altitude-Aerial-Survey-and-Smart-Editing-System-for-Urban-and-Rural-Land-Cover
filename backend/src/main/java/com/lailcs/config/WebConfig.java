package com.lailcs.config;

import com.lailcs.security.AuthInterceptor;
import com.lailcs.security.AuthPrincipalResolver;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.util.List;

@Configuration
public class WebConfig implements WebMvcConfigurer {

    private final AppProperties props;
    private final AuthInterceptor authInterceptor;
    private final AuthPrincipalResolver authPrincipalResolver;
    private final com.lailcs.security.AuditInterceptor auditInterceptor;

    public WebConfig(AppProperties props, AuthInterceptor authInterceptor,
                     AuthPrincipalResolver authPrincipalResolver,
                     com.lailcs.security.AuditInterceptor auditInterceptor) {
        this.props = props;
        this.authInterceptor = authInterceptor;
        this.authPrincipalResolver = authPrincipalResolver;
        this.auditInterceptor = auditInterceptor;
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/**")
                .allowedOriginPatterns(props.getCorsOrigins().toArray(new String[0]))
                .allowedMethods("GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS")
                .allowedHeaders("*")
                .exposedHeaders("X-Request-ID", "Content-Disposition")
                .allowCredentials(true)
                .maxAge(3600);
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(authInterceptor)
                .addPathPatterns("/api/v1/**")
                // 登录、注册、刷新不需要 token；健康检查给探活用
                .excludePathPatterns(
                        "/api/v1/auth/login",
                        "/api/v1/auth/register",
                        "/api/v1/auth/refresh",
                        "/api/v1/health",
                        "/api/v1/health/**",
                        // WebSocket 与预览图的 token 走 query（浏览器 API 不能自带头），
                        // 由各自的 handler 自己校验，否则这里一律 401
                        "/api/v1/ws/**",
                        "/api/v1/images/*/preview");
        // 审计拦截器排在鉴权之后：afterCompletion 里能拿到鉴权阶段塞进去的 principal
        registry.addInterceptor(auditInterceptor)
                .addPathPatterns("/api/v1/**")
                .excludePathPatterns("/api/v1/health", "/api/v1/health/**", "/api/v1/ws/**");
    }

    @Override
    public void addArgumentResolvers(List<HandlerMethodArgumentResolver> resolvers) {
        resolvers.add(authPrincipalResolver);
    }

    /** bcrypt rounds=12，与契约 §3 的种子密码哈希一致（库里已有 $2a$12$ 前缀的种子账号）。 */
    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder(12);
    }
}
