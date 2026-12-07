"""混合检索：BM25 + 哈希向量双路召回 → RRF 融合 → 启发式/Cross-encoder Rerank。"""
from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

from rank_bm25 import BM25Okapi

from .store import RagStore, hash_embedding, tokenize


@dataclass
class RetrievedChunk:
    chunkId: str
    documentId: str
    documentName: str
    heading: str
    content: str
    snippet: str
    score: float
    bm25Score: float
    vectorScore: float
    rrfScore: float
    rerankScore: float | None = None


class HybridRetriever:
    def __init__(self, store: RagStore) -> None:
        self.store = store

    @staticmethod
    def cosine(a: list[float], b: list[float]) -> float:
        if not a or not b:
            return 0.0
        return sum(x * y for x, y in zip(a, b))

    @staticmethod
    def rrf(
        bm25_hits: list[tuple[str, float]],
        vector_hits: list[tuple[str, float]],
        k: int = 60,
    ) -> dict[str, float]:
        scores: dict[str, float] = {}
        for hits in (bm25_hits, vector_hits):
            for rank, (cid, _score) in enumerate(hits):
                scores[cid] = scores.get(cid, 0.0) + 1.0 / (k + rank + 1)
        max_score = 2.0 / (k + 1)
        return {cid: raw / max_score for cid, raw in scores.items()}

    @staticmethod
    def make_snippet(content: str, query: str, max_len: int = 160) -> str:
        terms = [t for t in tokenize(query) if len(t) >= 2]
        pos = -1
        for t in terms:
            i = content.find(t)
            if i >= 0 and (pos < 0 or i < pos):
                pos = i
        start = 0 if pos < 0 else max(0, pos - 40)
        text = content[start : start + max_len].replace("\n", " ")
        prefix = "…" if start > 0 else ""
        suffix = "…" if start + max_len < len(content) else ""
        return f"{prefix}{text}{suffix}"

    def heuristic_rerank(self, query: str, chunks: list[RetrievedChunk]) -> dict[str, float]:
        """查询词覆盖率 60% + 首次命中位置 20% + 命中密度 20%（对齐 Node 侧）。"""
        q_tokens = set(tokenize(query))
        out: dict[str, float] = {}
        for c in chunks:
            tokens = tokenize(c.content)
            tset = set(tokens)
            matched = [t for t in q_tokens if t in tset]
            coverage = len(matched) / len(q_tokens) if q_tokens else 0.0
            first = min((tokens.index(t) for t in matched), default=len(tokens))
            position = 0.0 if first == len(tokens) else max(0.0, 1 - first / max(len(tokens), 1))
            density = min(1.0, len(matched) / (len(tokens) / 40)) if tokens else 0.0
            out[c.chunkId] = min(1.0, 0.6 * coverage + 0.2 * position + 0.2 * density)
        return out

    def retrieve(
        self,
        query: str,
        kb_id: str = "kb_faq_demo",
        top_k: int = 5,
        threshold: float = 0.65,
        rerank: bool = True,
    ) -> dict[str, Any]:
        started = time.perf_counter()
        chunks = self.store.all_chunks(kb_id)
        if not chunks:
            return {"chunks": [], "lowConfidence": True, "stages": {}}

        corpus = [tokenize(c["content"]) for c in chunks]
        bm25 = BM25Okapi(corpus)
        bm25_scores = bm25.get_scores(tokenize(query))
        bm25_hits = sorted(
            [(chunks[i]["chunkId"], float(bm25_scores[i])) for i in range(len(chunks))],
            key=lambda x: -x[1],
        )[: max(20, top_k * 3)]

        q_vec = hash_embedding(query)
        vec_hits = sorted(
            [
                (c["chunkId"], self.cosine(q_vec, c["embedding"]))
                for c in chunks
            ],
            key=lambda x: -x[1],
        )[: max(20, top_k * 3)]

        fused = self.rrf(bm25_hits, vec_hits)
        bm25_rank = {cid: i + 1 for i, (cid, _) in enumerate(bm25_hits)}
        vec_rank = {cid: i + 1 for i, (cid, _) in enumerate(vec_hits)}
        bm25_raw = dict(bm25_hits)
        vec_raw = dict(vec_hits)
        by_id = {c["chunkId"]: c for c in chunks}

        results: list[RetrievedChunk] = []
        for cid, rrf_score in sorted(fused.items(), key=lambda x: -x[1]):
            c = by_id[cid]
            results.append(
                RetrievedChunk(
                    chunkId=cid,
                    documentId=c["documentId"],
                    documentName=self.store.document_name(c["documentId"]),
                    heading=c["metadata"].get("heading", ""),
                    content=c["content"],
                    snippet=self.make_snippet(c["content"], query),
                    score=rrf_score,
                    bm25Score=bm25_raw.get(cid, 0.0),
                    vectorScore=vec_raw.get(cid, 0.0),
                    rrfScore=rrf_score,
                )
            )

        after_fusion = len(results)
        if rerank and len(results) > 1:
            candidates = results[: max(top_k * 2, 10)]
            rr = self.heuristic_rerank(query, candidates)
            for c in candidates:
                c.rerankScore = rr.get(c.chunkId, 0.0)
                c.score = 0.7 * c.rerankScore + 0.3 * c.rrfScore
            results = sorted(candidates, key=lambda c: -c.score)

        top = results[:top_k]
        low = (
            not top
            or top[0].score < threshold
            or top[0].vectorScore < 0.15
        )
        return {
            "query": query,
            "chunks": top,
            "lowConfidence": low,
            "threshold": threshold,
            "elapsedMs": int((time.perf_counter() - started) * 1000),
            "stages": {
                "bm25": len(bm25_hits),
                "vector": len(vec_hits),
                "fused": after_fusion,
                "reranked": len(results) if rerank else 0,
            },
        }
