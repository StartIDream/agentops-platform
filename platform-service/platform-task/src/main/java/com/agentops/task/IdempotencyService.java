package com.agentops.task;

import java.time.Duration;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

/**
 * Redis 幂等 token：替代 Node ToolExecutor 进程内 30s Map，解决多实例重复执行。
 * 无 Redis 时用 memory 实现降级（仅单实例，用于本地/测试）。
 */
public interface IdempotencyService {
    /** 首次返回 true，重复返回 false。 */
    boolean claim(String key, Duration ttl);
}

@Service
@ConditionalOnProperty(name = "task.idempotency", havingValue = "redis", matchIfMissing = false)
class RedisIdempotencyService implements IdempotencyService {

    private final StringRedisTemplate redis;

    RedisIdempotencyService(StringRedisTemplate redis) {
        this.redis = redis;
    }

    @Override
    public boolean claim(String key, Duration ttl) {
        return Boolean.TRUE.equals(redis.opsForValue().setIfAbsent("idem:" + key, "1", ttl));
    }
}

@Service
@ConditionalOnProperty(name = "task.idempotency", havingValue = "memory", matchIfMissing = true)
class MemoryIdempotencyService implements IdempotencyService {

    private final java.util.concurrent.ConcurrentHashMap<String, Long> seen = new java.util.concurrent.ConcurrentHashMap<>();

    @Override
    public boolean claim(String key, Duration ttl) {
        long now = System.currentTimeMillis();
        seen.entrySet().removeIf(e -> e.getValue() < now);
        return seen.putIfAbsent(key, now + ttl.toMillis()) == null;
    }
}
