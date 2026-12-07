"""FastAPI 装配：CORS + traceparent 中间件 + OTel + v1 路由。"""
from __future__ import annotations

import logging
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from .api.v1 import chat, experiments, health, prompts, rag
from .core.otel import current_trace_id, parse_traceparent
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
    parsed = parse_traceparent(request.headers.get("traceparent"))
    token = current_trace_id.set(parsed[0] if parsed else uuid.uuid4().hex)
    try:
        response = await call_next(request)
        response.headers["traceparent"] = request.headers.get(
            "traceparent", f"00-{current_trace_id.get()}-{uuid.uuid4().hex[:16]}-01"
        )
        return response
    finally:
        current_trace_id.reset(token)


app.include_router(health.router)
app.include_router(chat.router)
app.include_router(prompts.router)
app.include_router(experiments.router)
app.include_router(rag.router)
