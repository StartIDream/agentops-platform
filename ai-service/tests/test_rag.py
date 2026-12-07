"""RAG：BM25 + 向量 + RRF 融合与 LCEL 链。"""
import asyncio

from app.deps import get_services


def test_seed_chunks():
    s = get_services()
    chunks = s.rag_store.all_chunks("kb_faq_demo")
    assert len(chunks) == 5
    assert all(c["embedding"] for c in chunks)


def test_hybrid_retrieve():
    s = get_services()
    result = s.retriever.retrieve("发票怎么开？", top_k=3)
    assert len(result["chunks"]) == 3
    assert result["stages"]["bm25"] > 0 and result["stages"]["vector"] > 0
    top = result["chunks"][0]
    assert top.documentName or top.snippet
    assert 0 <= top.score <= 1.5


def test_low_confidence():
    s = get_services()
    result = s.retriever.retrieve("黑洞的 Wi-Fi 密码是什么？", top_k=3)
    assert result["lowConfidence"] is True


def test_lcel_chain_runs():
    from app.chains.rag_chain import build_rag_chain

    s = get_services()
    result = s.retriever.retrieve("退款多久到账", top_k=2)
    chain = build_rag_chain(s.retriever, s.registry, s.llm)
    answer = asyncio.run(chain.ainvoke(result))
    assert isinstance(answer, str) and "知识库" in answer
