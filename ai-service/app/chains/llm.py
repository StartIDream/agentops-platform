"""LLM 客户端：真实 OpenAI 兼容接口 + 无 Key 时的确定性 Mock（对齐 Node mockChat）。"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable

import httpx

from ..core.config import Settings


@dataclass
class ChatResult:
    content: str
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=lambda: {"promptTokens": 0, "completionTokens": 0})


class LLMClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    @property
    def is_mock(self) -> bool:
        return self.settings.use_mock_llm

    async def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        on_token: Callable[[str], None] | None = None,
        on_thinking: Callable[[str], None] | None = None,
        model: str | None = None,
        temperature: float | None = None,
    ) -> ChatResult:
        if self.is_mock:
            return await self._mock(messages, tools, on_token, on_thinking)
        return await self._real(messages, tools, on_token, on_thinking, model, temperature)

    async def _real(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None,
        on_token: Callable[[str], None] | None,
        on_thinking: Callable[[str], None] | None,
        model: str | None,
        temperature: float | None,
    ) -> ChatResult:
        payload: dict[str, Any] = {
            "model": model or self.settings.default_model,
            "messages": messages,
            "temperature": temperature if temperature is not None else self.settings.temperature,
            "stream": True,
            "stream_options": {"include_usage": True},
        }
        if tools:
            payload["tools"] = [
                {"type": "function", "function": {
                    "name": t["name"],
                    "description": t.get("description", ""),
                    "parameters": t.get("parameters", {}),
                }}
                for t in tools
            ]
        url = f"{self.settings.openai_base_url.rstrip('/')}/chat/completions"
        headers = {"Authorization": f"Bearer {self.settings.openai_api_key}"}
        content = ""
        calls: dict[int, dict[str, Any]] = {}
        usage = {"promptTokens": 0, "completionTokens": 0}
        async with httpx.AsyncClient(timeout=120) as client:
            async with client.stream("POST", url, json=payload, headers=headers) as resp:
                resp.raise_for_status()
                async for line in resp.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    raw = line[6:].strip()
                    if raw == "[DONE]":
                        break
                    chunk = json.loads(raw)
                    delta = chunk["choices"][0].get("delta", {}) if chunk.get("choices") else {}
                    if delta.get("content"):
                        content += delta["content"]
                        if on_token:
                            on_token(delta["content"])
                    if delta.get("reasoning_content") and on_thinking:
                        on_thinking(delta["reasoning_content"])
                    for tc in delta.get("tool_calls", []):
                        idx = tc.get("index", 0)
                        call = calls.setdefault(idx, {"id": "", "name": "", "arguments": ""})
                        call["id"] = call["id"] or tc.get("id", f"call_{idx}")
                        if tc.get("function", {}).get("name"):
                            call["name"] += tc["function"]["name"]
                        if tc.get("function", {}).get("arguments"):
                            call["arguments"] += tc["function"]["arguments"]
                    if chunk.get("usage"):
                        usage = {
                            "promptTokens": chunk["usage"].get("prompt_tokens", 0),
                            "completionTokens": chunk["usage"].get("completion_tokens", 0),
                        }
        return ChatResult(content=content, tool_calls=list(calls.values()), usage=usage)

    async def _mock(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None,
        on_token: Callable[[str], None] | None,
        on_thinking: Callable[[str], None] | None,
    ) -> ChatResult:
        last_user = next(
            (m["content"] for m in reversed(messages) if m.get("role") == "user"), ""
        )
        # LCEL 链把问题渲染进 system prompt，没有独立 user 消息时从 system 提取
        if not last_user:
            sys_msg = next((m["content"] for m in messages if m.get("role") == "system"), "")
            q = re.search(r"问题：(.+)$", sys_msg, re.MULTILINE)
            last_user = q.group(1).strip() if q else ""
        has_tool_result = any(m.get("role") == "tool" for m in messages)

        wants_tool = (
            bool(re.search(r"订单|退款|查询", last_user))
            and (bool(re.search(r"\d{6,}", last_user)) or bool(re.search(r"帮我|申请|我要|查一下", last_user)))
        )
        if wants_tool and not has_tool_result and tools:
            order_id = re.search(r"\d{6,}", last_user)
            order_id = order_id.group(0) if order_id else "202411001"
            want_refund = bool(re.search(r"退款|退货|退钱", last_user))
            if on_thinking:
                on_thinking(
                    "用户想退款，属于敏感操作，需要调用工具并人工确认……\n"
                    if want_refund
                    else "用户想查询订单，需要先调用工具获取真实数据……\n"
                )
            name = next(
                (t["name"] for t in tools if re.search(r"refund", t["name"], re.I)), None
            ) if want_refund else next(
                (t["name"] for t in tools if re.search(r"order", t["name"], re.I)), None
            )
            name = name or tools[0]["name"]
            args = (
                {"order_id": order_id, "amount": 299, "reason": "用户申请退款"}
                if want_refund else {"order_id": order_id}
            )
            return ChatResult(
                content="",
                tool_calls=[{"id": f"call_mock_{len(messages)}", "name": name,
                             "arguments": json.dumps(args, ensure_ascii=False)}],
                usage={"promptTokens": 180, "completionTokens": 32},
            )

        if has_tool_result:
            tool_msg = next(m["content"] for m in reversed(messages) if m.get("role") == "tool")
            try:
                data = json.loads(tool_msg)
            except (ValueError, TypeError):
                data = {}
            if data.get("refund_id"):
                answer = (
                    f"退款申请已提交，单号 {data['refund_id']}，金额 ¥{data.get('amount')}，"
                    f"预计 {data.get('eta', '1-3 个工作日')} 到账。如有其他问题，随时告诉我。"
                )
            elif data.get("error"):
                answer = f"抱歉，操作未完成：{data['error']}。如需继续，请重新发起或联系人工客服。"
            elif data.get("order_id"):
                status = "已发货" if data.get("status") == "shipped" else data.get("status", "处理中")
                answer = (
                    f"已为您查询到订单 {data['order_id']} 的信息：当前状态为「{status}」，"
                    f"承运商{data.get('carrier', '待确认')}，运单号 {data.get('tracking_no', '待生成')}，"
                    f"预计 {data.get('eta', '近期')} 送达。如有其他问题，随时告诉我。"
                )
            else:
                answer = f"已为您处理完成：{tool_msg}。如有其他问题，随时告诉我。"
        elif any(m.get("role") == "system" and "知识库参考" in str(m.get("content", "")) for m in messages):
            system = next(m["content"] for m in messages if m.get("role") == "system")
            match = re.search(r"来源：(.+?)\n(.+?)(?:\n\n|$)", system, re.S)
            if match:
                doc, snippet = match.group(1), match.group(2).strip()
                answer = (
                    f"根据知识库《{doc}》的相关内容：{snippet}。"
                    "以上信息来自知识库，如有出入请以官方说明为准。"
                )
            else:
                answer = "根据知识库内容：当前资料未覆盖该问题，建议联系人工客服核实。"
        elif re.search(r"发票", last_user):
            answer = (
                "电子发票可在订单详情页「申请发票」入口自助开具，通常在 24 小时内发送到您的邮箱。"
                "纸质发票请联系人工客服。"
            )
        else:
            answer = (
                f"您好！我是智能客服助手。已收到您的问题：「{last_user}」。我会尽力为您解答——"
                "目前运行在 Python AI 服务 Mock 模式（未配置 API Key），配置后接入真实模型。"
            )

        if on_thinking:
            on_thinking("已整理好回答，正在输出……\n")
        if on_token:
            for ch in answer:
                on_token(ch)
        return ChatResult(
            content=answer,
            usage={"promptTokens": 220, "completionTokens": max(1, len(answer) // 2)},
        )
