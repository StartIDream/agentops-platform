"""LangGraph StateGraph 定义 + 条件边 + interrupt 人工确认。

图流程：START → guardrail_in → retrieve → agent →(tools)→ guardrail_out → END
敏感工具在 tools 节点前 interrupt，恢复后继续；与 Node 侧 10 种 SSE 事件一一对应。
"""
from __future__ import annotations

import json
from contextvars import ContextVar
from typing import Any

from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from ..chains.llm import LLMClient
from ..core.otel import record, span
from ..prompts.registry import PromptRegistry
from ..rag.retriever import HybridRetriever
from .checkpointer import build_checkpointer
from .nodes.guardrail import BLOCKED_OUTPUT, check_input, check_output
from .nodes.tools import TOOL_SCHEMAS, execute_tool, validate_call
from .state import AgentState

EventSink = Any  # Callable[[dict], None]，由 API 层注入

# sink 是不可序列化的函数，不能放入 state（checkpointer 会 msgpack 序列化）；
# 用 ContextVar 注入到节点执行上下文，重启恢复时由 API 层重新 set。
event_sink_var: ContextVar[Any] = ContextVar("event_sink_var", default=None)


class AgentGraph:
    def __init__(
        self,
        llm: LLMClient,
        retriever: HybridRetriever,
        registry: PromptRegistry,
        redis_url: str = "",
        guardrail_config: dict[str, Any] | None = None,
    ) -> None:
        self.llm = llm
        self.retriever = retriever
        self.registry = registry
        self.guardrail_config = guardrail_config or {}
        self.checkpointer, self.checkpoint_mode = build_checkpointer(redis_url)
        self.graph = self._build()

    def _emit(self, state: AgentState, event: dict[str, Any]) -> None:
        sink = event_sink_var.get()
        if sink:
            sink(event)

    def _guardrail_in(self, state: AgentState) -> dict[str, Any]:
        with span("guardrail.input", {"stage": "input"}):
            result = check_input(state["input"], self.guardrail_config)
            if result["matches"]:
                record("guardrail", len(result["matches"]), stage="input", action="hit")
            for m in result["matches"]:
                self._emit(state, {
                    "type": "guardrail", "stage": "input",
                    "action": m["action"], "eventType": m["eventType"],
                    "ruleName": m["ruleName"], "severity": m["severity"],
                    "message": m["message"], "matches": len(result["matches"]),
                })
            if result["blocked"]:
                self._emit(state, {"type": "token", "delta": BLOCKED_OUTPUT})
                self._emit(state, {
                    "type": "error", "code": 42201, "message": BLOCKED_OUTPUT,
                })
                return {
                    "safe_input": "", "guardrail_blocked": True,
                    "guardrail_action": "blocked", "final_content": BLOCKED_OUTPUT,
                    "finished": True,
                }
            return {
                "safe_input": result["text"], "guardrail_blocked": False,
                "guardrail_action": "blocked" if result["matches"] else "allowed",
            }

    def _retrieve(self, state: AgentState) -> dict[str, Any]:
        with span("rag.retrieve", {"query": state["safe_input"]}):
            result = self.retriever.retrieve(state["safe_input"])
            citations: list[dict[str, Any]] = []
            context_items: list[str] = []
            for c in result["chunks"]:
                citation = {
                    "chunkId": c.chunkId, "docName": c.documentName,
                    "snippet": c.snippet, "score": round(c.score, 4),
                }
                citations.append(citation)
                context_items.append(
                    f"[{len(citations)}] 来源：{c.documentName}"
                    f"{' / ' + c.heading if c.heading else ''}\n{c.content[:900]}"
                )
                self._emit(state, {"type": "citation", **citation})
            return {
                "citations": citations,
                "low_confidence": result["lowConfidence"],
                "_rag_context": context_items,
            }

    async def _agent(self, state: AgentState) -> dict[str, Any]:
        with span("llm.plan", {"node": "agent"}):
            messages: list[dict[str, Any]] = [{"role": "user", "content": state["safe_input"]}]
            for m in state.get("messages", []):
                # add_messages reducer 会把 dict 转成 LangChain Message 对象
                if hasattr(m, "to_json"):
                    payload = m.to_json()
                    role = {"human": "user", "ai": "assistant", "tool": "tool"}.get(
                        str(payload.get("type", "")), str(payload.get("type", ""))
                    )
                    messages.append({
                        "role": role,
                        "content": payload.get("content", ""),
                        **({"tool_call_id": payload.get("tool_call_id")} if role == "tool" else {}),
                    })
                elif isinstance(m, dict) and m.get("role") in ("assistant", "tool"):
                    messages.append(m)

            prompt_name = "rag_answer"
            # A/B 分流由 API 层预计算后写入 state（纯 int/str，可被 checkpointer 序列化）
            version_id = state.get("ab_version_id") or state.get("prompt_version_id")
            try:
                system_prompt, used_vid, variant = self.registry.resolve(
                    prompt_name,
                    {"context": "\n\n".join(state.get("_rag_context", [])), "question": state["safe_input"]},
                    version_id=version_id,
                )
            except Exception:
                system_prompt = (
                    "你是专业售后客服助手。基于知识库回答并标注引用，不确定时建议联系人工客服。"
                )
                used_vid, variant = None, None

            tools = [t for t in TOOL_SCHEMAS if t["name"] in ("query_order", "apply_refund", "search_knowledge")]
            result = await self.llm.chat(
                [{"role": "system", "content": system_prompt}] + messages,
                tools=tools,
                on_token=lambda d: self._emit(state, {"type": "token", "delta": d}),
                on_thinking=lambda d: self._emit(state, {"type": "thinking", "delta": d}),
            )
            tool_calls = []
            for call in result.tool_calls:
                args = call.get("arguments") or {}
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except (ValueError, TypeError):
                        args = {}
                tool_calls.append({**call, "arguments": args})
                self._emit(state, {
                    "type": "tool_call", "toolName": call["name"],
                    "arguments": args, "executionId": call.get("id", ""),
                })
            return {
                "tool_calls": tool_calls,
                "_prompt_version_id": used_vid,
                "ab_variant": variant,
                "_usage": result.usage,
            }

    def _tools(self, state: AgentState) -> dict[str, Any]:
        """敏感工具前 interrupt：暂停图，等待人工审批后 Command(resume=...) 恢复。"""
        pending = [c for c in state.get("tool_calls", []) if not c.get("_done")]
        if not pending:
            return {"tool_results": []}
        sensitive = [c for c in pending if next(
            (t.get("sensitive", False) for t in TOOL_SCHEMAS if t["name"] == c["name"]), False
        )]
        if sensitive and not state.get("review_approved"):
            decision = interrupt({
                "type": "review_required",
                "reason": f"敏感工具 {', '.join(c['name'] for c in sensitive)} 需人工确认",
                "riskLevel": "high",
                "tool_calls": sensitive,
            })
            approved = decision is True or (
                isinstance(decision, dict) and bool(decision.get("approved"))
            )
            if not approved:
                results = [
                    {
                        "tool_call_id": c.get("id", ""), "name": c["name"],
                        "result": {"error": "人工审批拒绝"}, "status": "blocked",
                        "_done": True,
                    }
                    for c in sensitive
                ]
                for r in results:
                    self._emit(state, {
                        "type": "tool_result", "executionId": r["tool_call_id"],
                        "result": r["result"], "status": "blocked",
                    })
                return {"tool_results": results, "review_approved": False}
            # 审批通过：标记后继续往下执行工具，不提前 return
            state["review_approved"] = True

        results: list[dict[str, Any]] = []
        with span("tools.execute", {"node": "tools", "count": len(pending)}):
            for call in pending:
                name, args = call["name"], call.get("arguments") or {}
                error = validate_call(name, args, [])
                if error:
                    result: Any = {"error": error}
                    status = "blocked"
                else:
                    result = execute_tool(name, args)
                    status = "success"
                record("tools", 1, tool=name, status=status)
                rid = call.get("id", "")
                self._emit(state, {
                    "type": "tool_result", "executionId": rid,
                    "result": result, "status": status,
                })
                results.append({
                    "tool_call_id": rid, "name": name,
                    "result": result, "status": status, "_done": True,
                })
        return {
            "tool_results": results,
            "messages": [{"role": "assistant", "content": ""}]
            + [
                {
                    "role": "tool",
                    "tool_call_id": r["tool_call_id"],
                    "content": json.dumps(r["result"], ensure_ascii=False),
                }
                for r in results
            ],
        }

    async def _guardrail_out(self, state: AgentState) -> dict[str, Any]:
        with span("guardrail.output", {"stage": "output"}):
            content = state.get("final_content") or ""
            if not content:
                # 有工具结果时，让 LLM 基于结果二次生成最终回答
                result = await self.llm.chat(
                    [
                        {"role": "system", "content": "基于工具结果用中文给出简洁回答。"},
                        {"role": "user", "content": state["safe_input"]},
                    ] + [
                        {"role": "tool", "tool_call_id": r["tool_call_id"],
                         "content": json.dumps(r["result"], ensure_ascii=False)}
                        for r in state.get("tool_results", [])
                    ],
                    on_token=lambda d: self._emit(state, {"type": "token", "delta": d}),
                )
                content = result.content
                usage = state.get("_usage") or {"promptTokens": 0, "completionTokens": 0}
                usage = {
                    "promptTokens": usage.get("promptTokens", 0) + result.usage.get("promptTokens", 0),
                    "completionTokens": usage.get("completionTokens", 0) + result.usage.get("completionTokens", 0),
                }
            else:
                usage = state.get("_usage") or {"promptTokens": 0, "completionTokens": 0}

            if state.get("low_confidence") and state.get("citations"):
                warning = "\n\n⚠️ 知识库匹配度较低，以上回答仅供参考，建议联系人工客服核实。"
                content += warning
                self._emit(state, {"type": "token", "delta": warning})

            checked = check_output(content, self.guardrail_config)
            if checked["matches"]:
                record("guardrail", len(checked["matches"]), stage="output", action="hit")
            if checked["blocked"]:
                record("guardrail", 1, stage="output", action="blocked")
            for m in checked["matches"]:
                self._emit(state, {
                    "type": "guardrail", "stage": "output",
                    "action": m["action"], "eventType": m["eventType"],
                    "ruleName": m["ruleName"], "severity": m["severity"],
                    "message": m["message"], "matches": len(checked["matches"]),
                })
            if checked["blocked"]:
                content = "抱歉，本次回答触发了内容安全策略，已停止输出并转人工处理。"
                self._emit(state, {
                    "type": "guardrail", "stage": "output", "action": "blocked",
                    "eventType": "data_leak", "ruleName": "output.blocked",
                    "severity": "high", "message": "回答未通过安全检查",
                    "matches": len(checked["matches"]), "replacement": content,
                })
                self._emit(state, {
                    "type": "review_required", "reviewId": f"rev_{state.get('trace_id', '')[:8]}",
                    "reason": "输出触发内容安全策略", "riskLevel": "high",
                })
            else:
                content = checked["text"]
            return {
                "final_content": content, "final_usage": usage,
                "finished": True, "guardrail_action": "blocked" if checked["blocked"] else "allowed",
            }

    @staticmethod
    def _route_after_guardrail(state: AgentState) -> str:
        return END if state.get("guardrail_blocked") else "retrieve"

    @staticmethod
    def _route_after_agent(state: AgentState) -> str:
        return "tools" if state.get("tool_calls") else "guardrail_out"

    @staticmethod
    def _route_after_tools(state: AgentState) -> str:
        if state.get("tool_results") and any(
            r.get("status") == "success" for r in state["tool_results"]
        ):
            return "guardrail_out"
        return END

    def _build(self):
        builder = StateGraph(AgentState)
        builder.add_node("guardrail_in", self._guardrail_in)
        builder.add_node("retrieve", self._retrieve)
        builder.add_node("agent", self._agent)
        builder.add_node("tools", self._tools)
        builder.add_node("guardrail_out", self._guardrail_out)
        builder.add_edge(START, "guardrail_in")
        builder.add_conditional_edges("guardrail_in", self._route_after_guardrail,
                                      {END: END, "retrieve": "retrieve"})
        builder.add_edge("retrieve", "agent")
        builder.add_conditional_edges("agent", self._route_after_agent,
                                      {"tools": "tools", "guardrail_out": "guardrail_out"})
        builder.add_conditional_edges("tools", self._route_after_tools,
                                      {"guardrail_out": "guardrail_out", END: END})
        builder.add_edge("guardrail_out", END)
        return builder.compile(checkpointer=self.checkpointer, interrupt_before=[])

    def get_state(self, thread_id: str):
        return self.graph.get_state({"configurable": {"thread_id": thread_id}})

    async def astream(
        self,
        inputs: dict[str, Any],
        thread_id: str,
        sink: Any,
        resume_value: Any = None,
        resuming: bool = False,
    ) -> dict[str, Any]:
        """运行图并把事件推入 sink；返回最终 state。

        resuming=True 时用 Command(resume=...) 从 interrupt 断点继续。
        """
        config = {"configurable": {"thread_id": thread_id}}
        final: dict[str, Any] = {}
        payload = (
            Command(resume=resume_value)
            if resuming
            else inputs
        )
        token = event_sink_var.set(sink)
        interrupts: list[Any] = []
        try:
            async for chunk in self.graph.astream(payload, config=config, stream_mode="updates"):
                for node, update in chunk.items():
                    if node == "__interrupt__":
                        interrupts.extend(update if isinstance(update, list) else [update])
                    elif isinstance(update, dict):
                        final.update(update)
        finally:
            event_sink_var.reset(token)
        final["_interrupts"] = interrupts
        return final
