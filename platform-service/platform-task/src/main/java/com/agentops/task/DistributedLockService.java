package com.agentops.task;

import java.time.Duration;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

/**
 * 阶段 C：Redisson 分布式锁。
 *
 * <p>解决多实例下「同一资源并发处理」问题（如文档解析、评测任务、审计聚合）。
 * 生产用 {@code task.lock=redisson} 开启 Redisson；默认内存 {@link java.util.concurrent.locks.ReentrantLock}
 * 降级，仅单实例有效，用于本地/测试（无需 Redis）。
 *
 * <p>用法：
 * <pre>{@code
 * boolean ok = locks.tryRun("doc:" + docId, Duration.ofSeconds(30), () -> { ... });
 * }</pre>
 */
public interface DistributedLockService {

    /** 尝试在 {@code waitTime} 内获取锁，成功后执行任务，finally 释放；超时返回 false。 */
    boolean tryRun(String lockKey, Duration waitTime, Duration leaseTime, Runnable task);

    /** 与上行相同，带返回值；未获取到锁返回 {@code java.util.Optional.empty()}。 */
    <T> java.util.Optional<T> tryCall(
            String lockKey, Duration waitTime, Duration leaseTime, Supplier<T> task);
}

/** Redisson 实现：看门狗自动续期，leaseTime 到期强释放。 */
@Service
@ConditionalOnProperty(name = "task.lock", havingValue = "redisson")
class RedissonLockService implements DistributedLockService {

    private final org.redisson.api.RedissonClient redisson;

    RedissonLockService(org.redisson.api.RedissonClient redisson) {
        this.redisson = redisson;
    }

    @Override
    public boolean tryRun(String lockKey, Duration waitTime, Duration leaseTime, Runnable task) {
        org.redisson.api.RLock lock = redisson.getLock("lock:" + lockKey);
        boolean acquired = false;
        try {
            acquired = lock.tryLock(waitTime.toMillis(), leaseTime.toMillis(), TimeUnit.MILLISECONDS);
            if (!acquired) {
                return false;
            }
            task.run();
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } finally {
            // 只释放自己持有的锁，避免误删他人锁（Redisson 内部校验 threadId）
            if (acquired && lock.isHeldByCurrentThread()) {
                lock.unlock();
            }
        }
    }

    @Override
    public <T> java.util.Optional<T> tryCall(
            String lockKey, Duration waitTime, Duration leaseTime, Supplier<T> task) {
        final java.util.concurrent.atomic.AtomicReference<T> result = new java.util.concurrent.atomic.AtomicReference<>();
        boolean ok = tryRun(lockKey, waitTime, leaseTime, () -> result.set(task.get()));
        return ok ? java.util.Optional.ofNullable(result.get()) : java.util.Optional.empty();
    }
}

/** 内存降级实现：单实例有效，非分布式语义。 */
@Service
@ConditionalOnProperty(name = "task.lock", havingValue = "memory", matchIfMissing = true)
class MemoryLockService implements DistributedLockService {

    private final java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.locks.ReentrantLock> locks =
            new java.util.concurrent.ConcurrentHashMap<>();

    private java.util.concurrent.locks.ReentrantLock lockOf(String key) {
        return locks.computeIfAbsent(key, k -> new java.util.concurrent.locks.ReentrantLock());
    }

    @Override
    public boolean tryRun(String lockKey, Duration waitTime, Duration leaseTime, Runnable task) {
        java.util.concurrent.locks.ReentrantLock lock = lockOf(lockKey);
        try {
            if (!lock.tryLock(waitTime.toMillis(), TimeUnit.MILLISECONDS)) {
                return false;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
        try {
            task.run();
            return true;
        } finally {
            lock.unlock();
        }
    }

    @Override
    public <T> java.util.Optional<T> tryCall(
            String lockKey, Duration waitTime, Duration leaseTime, Supplier<T> task) {
        final java.util.concurrent.atomic.AtomicReference<T> result = new java.util.concurrent.atomic.AtomicReference<>();
        boolean ok = tryRun(lockKey, waitTime, leaseTime, () -> result.set(task.get()));
        return ok ? java.util.Optional.ofNullable(result.get()) : java.util.Optional.empty();
    }
}
