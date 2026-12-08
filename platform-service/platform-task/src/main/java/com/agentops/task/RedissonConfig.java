package com.agentops.task;

import org.redisson.Redisson;
import org.redisson.api.RedissonClient;
import org.redisson.config.Config;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Redisson 客户端：仅当 {@code task.lock=redisson} 时创建。
 * 这样默认（memory 模式）启动不依赖 Redis，符合「零外部中间件可跑」的项目承诺。
 */
@Configuration
@ConditionalOnProperty(name = "task.lock", havingValue = "redisson")
public class RedissonConfig {

    @Bean(destroyMethod = "shutdown")
    public RedissonClient redissonClient(
            @Value("${spring.data.redis.host:127.0.0.1}") String host,
            @Value("${spring.data.redis.port:6379}") int port,
            @Value("${spring.data.redis.password:}") String password) {
        Config config = new Config();
        String addr = "redis://" + host + ":" + port;
        config.useSingleServer()
                .setAddress(addr)
                .setPassword(password == null || password.isBlank() ? null : password)
                .setConnectionMinimumIdleSize(1)
                .setConnectionPoolSize(8);
        return Redisson.create(config);
    }
}
