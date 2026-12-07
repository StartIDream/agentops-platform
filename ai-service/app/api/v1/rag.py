"""RAG 检索调试接口与 LCEL 纯文本回答。"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ...deps import get_services

router = APIRouter(prefix="/v1/rag", tags=["rag"])


class RetrieveBody(BaseModel):
    query: str = Field(min_length=1)
    kbId: str = "kb_faq_demo"
    topK: int = 5
    threshold: float = 0.65
    rerank: bool = True


@router.post("/retrieve")
async def retrieve(body: RetrieveBody):
    result = get_services().retriever.retrieve(
        body.query, body.kbId, body.topK, body.threshold, body.rerank
    )
    return {
        "query": result["query"],
        "lowConfidence": result["lowConfidence"],
        "threshold": result["threshold"],
        "elapsedMs": result["elapsedMs"],
        "stages": result["stages"],
        "chunks": [
            {
                "chunkId": c.chunkId, "docName": c.documentName,
                "heading": c.heading, "snippet": c.snippet,
                "content": c.content, "score": round(c.score, 4),
                "bm25Score": round(c.bm25Score, 4),
                "vectorScore": round(c.vectorScore, 4),
                "rerankScore": c.rerankScore,
            }
            for c in result["chunks"]
        ],
    }


class AnswerBody(RetrieveBody):
    versionId: int | None = None


@router.post("/answer")
async def answer(body: AnswerBody):
    s = get_services()
    result = s.retriever.retrieve(body.query, body.kbId, body.topK, body.threshold, body.rerank)
    from ...chains.rag_chain import build_rag_chain

    chain = build_rag_chain(s.retriever, s.registry, s.llm, body.versionId)
    try:
        text = await chain.ainvoke(result)
    except Exception as exc:
        raise HTTPException(500, f"LCEL 链执行失败: {exc}") from exc
    return {"answer": text, "lowConfidence": result["lowConfidence"]}
