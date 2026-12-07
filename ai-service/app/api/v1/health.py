"""健康检查与引擎元信息。"""
from __future__ import annotations

from fastapi import APIRouter

from ...deps import get_services

router = APIRouter(prefix="/v1", tags=["health"])


@router.get("/health")
async def health():
    s = get_services()
    return {
        "status": "ok",
        "service": "ai-service",
        "version": "0.1.0",
        "engine": "langgraph",
        "llmMode": "mock" if s.llm.is_mock else "real",
        "checkpointer": s.graph.checkpoint_mode,
        "otel": s.otel_enabled,
        "promptTemplates": len(s.versioning.list_templates()),
    }
