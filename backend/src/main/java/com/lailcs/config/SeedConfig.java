package com.lailcs.config;

import com.lailcs.repo.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.util.List;
import java.util.UUID;

/**
 * 演示与联调用的种子账号（与 guide §3.6 一致，幂等：已存在就跳过）。
 *
 * <p>课设验收要求"拿到仓库、`docker compose up` 就能登录"，所以默认开启；
 * 生产语义下把它关掉即可：`app.seed-enabled=false`。
 */
@Configuration
@ConditionalOnProperty(name = "app.seed-enabled", havingValue = "true", matchIfMissing = true)
public class SeedConfig {

    private static final Logger log = LoggerFactory.getLogger(SeedConfig.class);

    private record Seed(String username, String password, String displayName, String role) {
    }

    private static final List<Seed> SEEDS = List.of(
            new Seed("admin", "admin123", "管理员", "admin"),
            new Seed("surveyor1", "123456", "调查员1", "surveyor"),
            new Seed("reviewer1", "123456", "审核员1", "reviewer")
    );

    @Bean
    public ApplicationRunner seedUsers(UserRepository users, PasswordEncoder encoder) {
        return args -> {
            int created = 0;
            for (Seed seed : SEEDS) {
                if (users.existsByUsername(seed.username())) {
                    continue;
                }
                users.insert(UUID.randomUUID(), seed.username(),
                        encoder.encode(seed.password()), seed.displayName(), seed.role());
                created++;
            }
            if (created > 0) {
                log.info("已创建种子账号 {} 个（admin/admin123、surveyor1/123456、reviewer1/123456）", created);
            }
        };
    }
}
