"""AgentState：LangGraph 状态定义（messages + trace_id + citations + guardrail）。"""
from __future__ import annotations

from typing import Annotated, Any, TypedDict

from langgraph.graph.message import add_messages


class AgentState(TypedDict, total=False):
    messages: Annotated[list[dict[str, Any]], add_messages]
    trace_id: str
    conversation_id: str
    tenant_id: str
    user_id: str
    input: str
    safe_input: str
    guardrail_action: str
    guardrail_blocked: bool
    low_confidence: bool
    citations: list[dict[str, Any]]
    tool_calls: list[dict[str, Any]]
    tool_results: list[dict[str, Any]]
    need_review: bool
    review_id: str
    review_approved: bool
    final_content: str
    final_usage: dict[str, int]
    final_cost: float
    finished: bool
    error: str
    prompt_version_id: int | None
    experiment_id: int | None
    ab_variant: str | None
    # 内部字段（均为纯数据，可安全写入 checkpointer 快照）
    _rag_context: list[str]
    _usage: dict[str, int]
    _prompt_version_id: int | None
