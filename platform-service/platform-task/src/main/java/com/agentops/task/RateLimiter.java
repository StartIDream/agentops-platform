package com.agentops.task;

import java.time.Duration;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

/**
 * Redis 令牌桶限流：Lua 脚本保证原子性；无 Redis 时不加载（用 memory 版替代）。
 */
@Service
@ConditionalOnProperty(name = "task.rate-limit", havingValue = "redis", matchIfMissing = false)
public class RateLimiter {

    private static final String LUA = """
            local key = KEYS[1]
            local now = tonumber(ARGV[1])
            local rate = tonumber(ARGV[2])
            local capacity = tonumber(ARGV[3])
            local tokens = tonumber(redis.call('hget', key, 'tokens') or capacity)
            local last = tonumber(redis.call('hget', key, 'last') or now)
            tokens = math.min(capacity, tokens + (now - last) * rate)
            local allowed = 0
            if tokens >= 1 then tokens = tokens - 1; allowed = 1 end
            redis.call('hset', key, 'tokens', tokens, 'last', now)
            redis.call('pexpire', key, 60000)
            return allowed
            """;

    private final StringRedisTemplate redis;

    public RateLimiter(StringRedisTemplate redis) {
        this.redis = redis;
    }

    @SuppressWarnings("unchecked")
    public boolean allow(String key, int capacity, int tokensPerSecond) {
        long now = System.currentTimeMillis();
        Object result = redis.execute(
                new org.springframework.data.redis.core.script.DefaultRedisScript<>(LUA, Long.class),
                java.util.List.of("rate:" + key),
                String.valueOf(now), String.valueOf(tokensPerSecond), String.valueOf(capacity));
        return result != null && ((Number) result).longValue() == 1;
    }
}
