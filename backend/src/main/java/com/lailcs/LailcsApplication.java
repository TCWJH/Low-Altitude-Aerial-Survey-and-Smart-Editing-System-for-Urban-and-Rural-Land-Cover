package com.lailcs;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * LAI-LCS 后端入口（Java / Spring Boot 3）。
 *
 * <p>与契约 docs/00-api-contract.md 一一对应：32 个对外接口 + 1 个内部回调接口。
 * 数据库访问统一走 JdbcTemplate（空间 SQL 全部手写），不使用 JPA。
 *
 * <p>两种运行形态（同一个 jar）：
 * <ul>
 *   <li>默认：Web 服务，端口 8000；</li>
 *   <li>{@code --spring.profiles.active=worker}：不启 Web，从 Redis 队列取推理任务执行。</li>
 * </ul>
 */
@SpringBootApplication
@ConfigurationPropertiesScan
@EnableAsync
@EnableScheduling
public class LailcsApplication {

    public static void main(String[] args) {
        SpringApplication.run(LailcsApplication.class, args);
    }
}
