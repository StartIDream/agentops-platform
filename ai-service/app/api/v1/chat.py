"""POST /v1/chat/stream：严格产出 10 种 SSE 事件，与 Node 侧契约一致。"""
from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from ...core.otel import current_trace_id, parse_traceparent, record
from ...deps import get_services
from ...schemas.chat import (
    ChatRequest,
    DoneEvent,
    ErrorEvent,
    ReviewRequiredEvent,
    TraceEvent,
    Usage,
    sse,
)

router = APIRouter(prefix="/v1")


@dataclass
class Session:
    resume: asyncio.Queue = field(default_factory=asyncio.Queue)
    review_id: str = ""


def _resolve_trace_id(request: Request) -> str:
    parsed = parse_traceparent(request.headers.get("traceparent"))
    if parsed:
        return parsed[0]
    token = current_trace_id.get()
    return token or uuid.uuid4().hex


def _cost_cny(usage: dict[str, int]) -> float:
    """与 Node model_configs 一致的简化计价（元/百万 token）。"""
    return round(
        usage.get("promptTokens", 0) / 1_000_000 * 1.0
        + usage.get("completionTokens", 0) / 1_000_000 * 5.0,
        6,
    )


@router.post("/chat/stream")
async def chat_stream(req: ChatRequest, request: Request):
    services = get_services()
    trace_id = _resolve_trace_id(request)
    thread_id = req.conversation_id or f"conv_{uuid.uuid4().hex[:14]}"
    review_id = f"rev_{trace_id[:8]}"
    session = Session(review_id=review_id)
    services.sessions[review_id] = session

    started = time.perf_counter()
    sink: asyncio.Queue[dict | None] = asyncio.Queue()

    inputs = {
        "messages": [{"role": "user", "content": req.content}],
        "input": req.content,
        "trace_id": trace_id,
        "conversation_id": thread_id,
        "tenant_id": req.tenant_id,
        "prompt_version_id": req.prompt_version_id,
        "experiment_id": req.experiment_id,
    }
    # A/B 分流在 API 层完成，只把纯数据交给图（checkpointer 序列化安全）
    if req.experiment_id and not req.prompt_version_id:
        assignment = services.experiments.assign(req.experiment_id, trace_id)
        if assignment:
            inputs["ab_version_id"] = assignment["version_id"]
            inputs["ab_variant"] = assignment["variant"]

    async def driver() -> None:
        resuming = False
        resume_value = None
        try:
            while True:
                final = await services.graph.astream(
                    inputs, thread_id, sink.put_nowait,
                    resume_value=resume_value, resuming=resuming,
                )
                interrupts = final.get("_interrupts", [])
                if interrupts:
                    payload = interrupts[0].value if hasattr(interrupts[0], "value") else {}
                    reason = payload.get("reason", "敏感操作需人工确认") if isinstance(payload, dict) else str(payload)
                    risk = payload.get("riskLevel", "high") if isinstance(payload, dict) else "high"
                    sink.put_nowait({
                        "type": "review_required", "reviewId": review_id,
                        "reason": reason, "riskLevel": risk,
                    })
                    resume_value = await session.resume.get()
                    resuming = True
                    continue

                latency_ms = int((time.perf_counter() - started) * 1000)
                status = "blocked" if final.get("guardrail_blocked") else "success"
                record("requests", 1, engine="langgraph", status=status)
                record("latency", latency_ms, engine="langgraph", status=status)

                # 与 Node 侧一致：输入护栏拦截只发 error，不发 done
                if not final.get("guardrail_blocked"):
                    usage = final.get("final_usage") or {"promptTokens": 0, "completionTokens": 0}
                    record("tokens", usage.get("promptTokens", 0), kind="prompt")
                    record("tokens", usage.get("completionTokens", 0), kind="completion")
                    record("cost", _cost_cny(usage), engine="langgraph")
                    sink.put_nowait({
                        "type": "done",
                        "messageId": f"msg_{uuid.uuid4().hex[:12]}",
                        "usage": usage,
                        "cost": _cost_cny(usage),
                        "latencyMs": latency_ms,
                        "lowConfidence": bool(final.get("low_confidence", False)),
                    })
                break
        except Exception as exc:
            record("requests", 1, engine="langgraph", status="error")
            sink.put_nowait({"type": "error", "code": 50001, "message": str(exc)})
        finally:
            sink.put_nowait(None)

    async def generate():
        yield sse(TraceEvent(traceId=trace_id))
        task = asyncio.create_task(driver())
        try:
            while True:
                event = await sink.get()
                if event is None:
                    break
                # 把 dict 转成对应 Pydantic 事件以保证字段形状一致
                from ...schemas.chat import (
                    CitationEvent, DeltaEvent, GuardrailEvent,
                    ToolCallEvent, ToolResultEvent,
                )
                t = event.get("type")
                if t == "review_required":
                    model = ReviewRequiredEvent(**event)
                elif t == "done":
                    model = DoneEvent(**{**event, "usage": Usage(**event["usage"])})
                elif t == "error":
                    model = ErrorEvent(**event)
                elif t in ("token", "thinking"):
                    model = DeltaEvent(type=t, delta=event["delta"])
                elif t == "citation":
                    model = CitationEvent(**event)
                elif t == "guardrail":
                    model = GuardrailEvent(**event)
                elif t == "tool_call":
                    model = ToolCallEvent(**event)
                elif t == "tool_result":
                    model = ToolResultEvent(**event)
                else:
                    continue
                yield sse(model)
        finally:
            if not task.done():
                task.cancel()
            services.sessions.pop(review_id, None)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
            "traceparent": request.headers.get("traceparent", ""),
        },
    )


@router.post("/chat/review/{review_id}/approve")
async def approve_review(review_id: str, body: dict):
    services = get_services()
    session = services.sessions.get(review_id)
    if not session:
        return {"ok": False, "message": "审批会话不存在或已结束"}
    await session.resume.put(bool(body.get("approved", True)))
    return {"ok": True, "reviewId": review_id, "approved": bool(body.get("approved", True))}
