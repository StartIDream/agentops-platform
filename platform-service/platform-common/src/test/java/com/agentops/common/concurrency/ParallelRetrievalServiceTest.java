package com.agentops.common.concurrency;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.concurrent.Executor;

import org.junit.jupiter.api.Test;

import com.agentops.common.concurrency.ParallelRetrievalService.Hit;
import com.agentops.common.concurrency.ParallelRetrievalService.Retriever;

class ParallelRetrievalServiceTest {

    /** 同步 executor：测试确定性，生产用 retrievalExecutor 线程池。 */
    private final Executor direct = Runnable::run;

    @Test
    void fusesTwoRetrieversWithRrf() {
        Retriever bm25 = q -> List.of(new Hit("doc1", 0.9), new Hit("doc2", 0.8));
        Retriever vector = q -> List.of(new Hit("doc2", 0.95), new Hit("doc3", 0.7));
        ParallelRetrievalService service = new ParallelRetrievalService(direct, List.of(bm25, vector));

        List<Hit> fused = service.retrieve("退款政策");
        assertEquals(3, fused.size());
        // doc2 在两个召回列表都出现，RRF 融合分最高
        assertEquals("doc2", fused.get(0).id());
        assertTrue(fused.get(0).score() > fused.get(1).score());
    }

    @Test
    void returnsEmptyWhenNoRetriever() {
        assertTrue(new ParallelRetrievalService(direct, List.of()).retrieve("x").isEmpty());
    }
}
