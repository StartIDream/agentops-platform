package com.agentops.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.redisson.Redisson;
import org.redisson.api.RedissonClient;
import org.redisson.config.Config;

/**
 * 真实 Redis 上的 Redisson 分布式锁互斥验证（IT：需先起 infra profile 的 Redis）。
 * 无 Redis 时自动跳过（assumeTrue），不影响 CI 的确定性单测。
 */
class RedissonLockIT {

    private RedissonClient client;
    private DistributedLockService locks;
    private String key;

    @BeforeEach
    void setUp() {
        Config config = new Config();
        config.useSingleServer().setAddress("redis://127.0.0.1:6379").setConnectionMinimumIdleSize(1);
        try {
            client = Redisson.create(config);
            client.getBucket("it:ping:" + System.nanoTime()).trySet("1"); // 触发连接
            locks = new RedissonLockService(client);
            key = "it:lock:" + System.nanoTime();
        } catch (Exception e) {
            assumeTrue(false, "Redis 不可达，跳过 IT: " + e.getMessage());
        }
    }

    @Test
    void mutexAcrossThreadsOnRealRedis() throws Exception {
        AtomicInteger active = new AtomicInteger();
        AtomicInteger max = new AtomicInteger();
        CountDownLatch done = new CountDownLatch(2);

        Runnable task = () -> {
            boolean ok = locks.tryRun(key, Duration.ofSeconds(3), Duration.ofSeconds(10), () -> {
                int now = active.incrementAndGet();
                max.accumulateAndGet(now, Math::max);
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                } finally {
                    active.decrementAndGet();
                }
            });
            assertTrue(ok);
            done.countDown();
        };

        new Thread(task).start();
        new Thread(task).start();
        assertTrue(done.await(5, TimeUnit.SECONDS));
        assertEquals(1, max.get(), "真实 Redis 锁下临界区最多一个线程");
    }

    @Test
    void busyLockReturnsFalseQuickly() throws Exception {
        CountDownLatch holding = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        Thread holder = new Thread(() -> locks.tryRun(key, Duration.ZERO, Duration.ofSeconds(5), () -> {
            holding.countDown();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }));
        holder.start();
        try {
            assertTrue(holding.await(3, TimeUnit.SECONDS));
            assertFalse(locks.tryRun(key, Duration.ofMillis(100), Duration.ofSeconds(5), () -> {}));
        } finally {
            release.countDown();
            holder.join(2000);
        }
    }
}
