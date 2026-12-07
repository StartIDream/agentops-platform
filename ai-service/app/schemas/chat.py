"""与 Node server/src/types/index.ts 的 StreamEvent 契约一一对应。"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    content: str = Field(min_length=1, max_length=8000)
    conversation_id: str = ""
    agent_id: str = ""
    tenant_id: str = "demo"
    stream: bool = True
    engine: Literal["node", "langgraph"] = "langgraph"
    # A/B 实验上下文：命中 prompt 实验时指定
    experiment_id: int | None = None
    prompt_version_id: int | None = None


class Usage(BaseModel):
    promptTokens: int = 0
    completionTokens: int = 0


class TraceEvent(BaseModel):
    type: Literal["trace"] = "trace"
    traceId: str


class DeltaEvent(BaseModel):
    type: Literal["thinking", "token"]
    delta: str


class ToolCallEvent(BaseModel):
    type: Literal["tool_call"] = "tool_call"
    toolName: str
    arguments: Any
    executionId: str


class ToolResultEvent(BaseModel):
    type: Literal["tool_result"] = "tool_result"
    executionId: str
    result: Any
    status: str


class CitationEvent(BaseModel):
    type: Literal["citation"] = "citation"
    chunkId: str
    docName: str
    snippet: str
    score: float


class GuardrailEvent(BaseModel):
    type: Literal["guardrail"] = "guardrail"
    stage: Literal["input", "output"]
    action: Literal["blocked", "sanitized", "allowed", "escalated"]
    eventType: str
    ruleName: str
    severity: str
    message: str
    matches: int
    replacement: str | None = None


class ReviewRequiredEvent(BaseModel):
    type: Literal["review_required"] = "review_required"
    reviewId: str
    reason: str
    riskLevel: str


class DoneEvent(BaseModel):
    type: Literal["done"] = "done"
    messageId: str
    usage: Usage
    cost: float
    latencyMs: int
    lowConfidence: bool = False


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    code: int
    message: str


StreamEvent = (
    TraceEvent
    | DeltaEvent
    | ToolCallEvent
    | ToolResultEvent
    | CitationEvent
    | GuardrailEvent
    | ReviewRequiredEvent
    | DoneEvent
    | ErrorEvent
)


def sse(event: BaseModel) -> str:
    """前端 useChatSSE.ts 解析格式：event: <type> / data: <json> / 空行。"""
    data = event.model_dump_json(by_alias=True, exclude_none=True)
    return f"event: {event.type}\ndata: {data}\n\n"
