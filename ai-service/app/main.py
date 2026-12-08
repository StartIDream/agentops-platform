"""FastAPI 装配：CORS + traceparent 中间件 + OTel + v1 路由。"""
from __future__ import annotations

import logging
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from .api.v1 import chat, experiments, health, prompts, rag
from .core.otel import (
    current_trace_id,
    extract_context,
    inject_context,
    otel_enabled,
    parse_traceparent,
)
from .deps import get_services

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

@asynccontextmanager
async def lifespan(_app: FastAPI):
    s = get_services()
    logger.info(
        "[ai-service] ready · llm=%s · checkpointer=%s · otel=%s",
        "mock" if s.llm.is_mock else "real",
        s.graph.checkpoint_mode,
        s.otel_enabled,
    )
    yield


app = FastAPI(
    title="AgentOps AI Service",
    description="Python / FastAPI / LangGraph / LangChain · 阶段 B",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def traceparent_middleware(request: Request, call_next):
    """阶段 D：从入站 traceparent 恢复 OTel remote parent，使下游 span 挂到同一 traceId。"""
    parsed = parse_traceparent(request.headers.get("traceparent"))
    token = current_trace_id.set(parsed[0] if parsed else uuid.uuid4().hex)

    # 恢复 OTel context（含 Java/Node 传入的 remote parent span）
    ctx = extract_context(request.headers)
    if ctx is not None:
        from opentelemetry import trace, context

        tracer = trace.get_tracer("agentops.ai-service")
        span_ctx = tracer.start_as_current_span(
            f"HTTP {request.method} {request.url.path}", context=ctx
        )
        span = span_ctx.__enter__()
        try:
            span.set_attribute("http.method", request.method)
            span.set_attribute("http.route", request.url.path)
            if parsed:
                span.set_attribute("agentops.upstream_trace_id", parsed[0])
            response = await call_next(request)
            span.set_attribute("http.status_code", response.status_code)
        finally:
            span_ctx.__exit__(None, None, None)
    else:
        response = await call_next(request)

    # 出向 traceparent：优先用 OTel propagator 注入当前 span；未启用时透传入站或新生成
    tp_headers: dict[str, str] = {}
    inject_context(tp_headers)
    tp = tp_headers.get("traceparent") or request.headers.get("traceparent") or (
        f"00-{current_trace_id.get()}-{uuid.uuid4().hex[:16]}-01"
    )
    response.headers["traceparent"] = tp
    current_trace_id.reset(token)
    return response


app.include_router(health.router)
app.include_router(chat.router)
app.include_router(prompts.router)
app.include_router(experiments.router)
app.include_router(rag.router)
