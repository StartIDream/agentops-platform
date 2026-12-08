package com.agentops.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.Test;

/** 内存降级锁的互斥性与返回值语义（无需 Redis，CI 可跑）。 */
class MemoryLockServiceTest {

    private final DistributedLockService locks = new MemoryLockService();

    @Test
    void sameKeyIsMutuallyExclusive() throws Exception {
        AtomicInteger active = new AtomicInteger();
        AtomicInteger maxActive = new AtomicInteger();
        ExecutorService pool = Executors.newFixedThreadPool(4);
        CountDownLatch ready = new CountDownLatch(4);
        CountDownLatch start = new CountDownLatch(1);

        try {
            for (int i = 0; i < 4; i++) {
                pool.submit(() -> {
                    ready.countDown();
                    try {
                        start.await();
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                    locks.tryRun("doc:shared", Duration.ofSeconds(2), Duration.ofSeconds(5), () -> {
                        int now = active.incrementAndGet();
                        maxActive.accumulateAndGet(now, Math::max);
                        try {
                            Thread.sleep(20);
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        } finally {
                            active.decrementAndGet();
                        }
                    });
                });
            }
            assertTrue(ready.await(2, TimeUnit.SECONDS));
            start.countDown();
            pool.shutdown();
            assertTrue(pool.awaitTermination(5, TimeUnit.SECONDS));
            assertEquals(1, maxActive.get(), "同一 key 的临界区最多一个线程进入");
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void differentKeysRunConcurrently() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch inside = new CountDownLatch(2);
        try {
            Future<Boolean> f1 = pool.submit(() -> locks.tryRun("key:a", Duration.ofSeconds(1),
                    Duration.ofSeconds(5), () -> {
                        inside.countDown();
                        try {
                            Thread.sleep(300);
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        }
                    }));
            Future<Boolean> f2 = pool.submit(() -> locks.tryRun("key:b", Duration.ofSeconds(1),
                    Duration.ofSeconds(5), () -> {
                        inside.countDown();
                        try {
                            Thread.sleep(300);
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        }
                    }));
            assertTrue(inside.await(2, TimeUnit.SECONDS), "不同 key 应能并发进入");
            assertTrue(f1.get() && f2.get());
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void tryCallReturnsValueAndEmptyOnBusy() throws InterruptedException {
        String value = locks.tryCall("calc:1", Duration.ZERO, Duration.ofSeconds(5), () -> "done").orElse(null);
        assertEquals("done", value);

        // 用一个持锁线程占住 key，主线程立即 tryCall 应拿不到锁
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        Thread holder = new Thread(() -> locks.tryRun("calc:busy", Duration.ZERO, Duration.ofSeconds(5), () -> {
            locked.countDown();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }));
        holder.start();
        try {
            assertTrue(locked.await(2, TimeUnit.SECONDS));
            assertFalse(locks.tryCall("calc:busy", Duration.ofMillis(50), Duration.ofSeconds(5), () -> "x").isPresent());
        } finally {
            release.countDown();
            holder.join(2000);
        }
    }
}
