package com.agentops.common.concurrency;

import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

/** CompletableFuture 并行 BM25 / 向量召回，再按 RRF(k=60) 融合——对应压测对比串行 P95。 */
@Service
public class ParallelRetrievalService {

    public record Hit(String id, double score) {}
    public interface Retriever {
        List<Hit> search(String query);
    }

    private final Executor executor;
    private final List<Retriever> retrievers;

    public ParallelRetrievalService(
            @Qualifier("retrievalExecutor") Executor executor,
            List<Retriever> retrievers) {
        this.executor = executor;
        this.retrievers = retrievers;
    }

    public List<Hit> retrieve(String query) {
        if (retrievers.isEmpty()) return List.of();
        List<CompletableFuture<List<Hit>>> futures = retrievers.stream()
                .map(r -> CompletableFuture.supplyAsync(() -> r.search(query), executor))
                .toList();
        CompletableFuture.allOf(futures.toArray(new CompletableFuture[0])).join();

        Map<String, Double> fused = new HashMap<>();
        for (CompletableFuture<List<Hit>> f : futures) {
            List<Hit> hits = f.join();
            for (int i = 0; i < hits.size(); i++) {
                Hit hit = hits.get(i);
                fused.merge(hit.id(), 1.0 / (60 + i + 1), Double::sum);
            }
        }
        return fused.entrySet().stream()
                .map(e -> new Hit(e.getKey(), e.getValue()))
                .sorted(Comparator.comparingDouble(Hit::score).reversed())
                .toList();
    }
}
