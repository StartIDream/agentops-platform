package com.agentops.common.concurrency;

import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;

import com.agentops.common.concurrency.ParallelRetrievalService.Hit;
import com.agentops.common.concurrency.ParallelRetrievalService.Retriever;

/**
 * 微基准：CompletableFuture 并行召回 vs 串行的延迟对比（阶段 C 方案 5.2② 要求）。
 * 用两个模拟 retriever（各 sleep 12ms 模拟 BM25 / 向量检索 I/O）对比 P50/P95。
 * 这是 JVM 层的方法级基准，不依赖 MySQL/向量库；与 /health 端到端压测互补。
 *
 * <p>默认不跑（IT 后缀），显式执行：
 * {@code mvn -pl platform-common -am test -Dtest=ParallelRetrievalBenchIT -Dsurefire.failIfNoSpecifiedTests=false}
 */
class ParallelRetrievalBenchIT {

    private static final int ITERATIONS = 200;
    private static final int SLEEP_MS = 12;

    @Test
    void parallelVsSerialP95() throws IOException, InterruptedException {
        Retriever bm25 = simulate("bm25");
        Retriever vector = simulate("vector");
        ExecutorService pool = Executors.newFixedThreadPool(4);

        List<Long> serial = new ArrayList<>();
        List<Long> parallel = new ArrayList<>();
        for (int i = 0; i < ITERATIONS; i++) {
            long t0 = System.nanoTime();
            bm25.search("q");
            vector.search("q");
            serial.add(TimeUnit.NANOSECONDS.toMicros(System.nanoTime() - t0));

            ParallelRetrievalService svc = new ParallelRetrievalService(pool, List.of(bm25, vector));
            t0 = System.nanoTime();
            svc.retrieve("q");
            parallel.add(TimeUnit.NANOSECONDS.toMicros(System.nanoTime() - t0));
        }
        pool.shutdown();
        assertTrue(pool.awaitTermination(5, TimeUnit.SECONDS));

        double serialP95 = percentile(serial, 0.95) / 1000.0;
        double parallelP95 = percentile(parallel, 0.95) / 1000.0;
        double speedup = serialP95 / parallelP95;

        String evidence = """
                {
                  "iterations": %d,
                  "simulated_retriever_latency_ms": %d,
                  "serial_p95_ms": %.3f,
                  "parallel_p95_ms": %.3f,
                  "p95_speedup": %.2f,
                  "note": "方法级微基准：两个各 sleep 12ms 的模拟 retriever，CompletableFuture 并行 vs 串行；非端到端 RAG（需真实语料/向量库）"
                }
                """.formatted(ITERATIONS, SLEEP_MS, serialP95, parallelP95, speedup);
        // surefire working dir = platform-common，../../.. 到仓库根 agent-platform
        Path out = Path.of("..", "..", "..", "observability", "evidence", "parallel-retrieval-bench.json");
        Files.createDirectories(out.getParent());
        Files.writeString(out, evidence, StandardCharsets.UTF_8);
        System.out.println(evidence);

        assertTrue(speedup > 1.3, "并行 P95 应显著低于串行（实测 speedup=" + speedup + "）");
    }

    private static Retriever simulate(String name) {
        return q -> {
            try {
                TimeUnit.MILLISECONDS.sleep(SLEEP_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return List.of(new Hit(name + "-doc1", 1.0));
        };
    }

    private static long percentile(List<Long> values, double p) {
        List<Long> copy = new ArrayList<>(values);
        copy.sort(Comparator.naturalOrder());
        int idx = (int) Math.ceil(copy.size() * p) - 1;
        return copy.get(Math.max(0, idx));
    }
}
