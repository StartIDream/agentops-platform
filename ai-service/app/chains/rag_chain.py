"""LangChain LCEL RAG 链：retriever | prompt | llm | parser。

链本身是可组合的 Runnable；SSE 流式输出由 Graph 的 agent 节点调用 llm.chat 完成，
本链用于 /v1/rag/answer 调试接口与双引擎对比的纯文本路径。
"""
from __future__ import annotations

import asyncio
import re
from typing import Any

from langchain_core.messages import AIMessage
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import RunnableLambda

from ..prompts.registry import PromptRegistry


DEFAULT_PROMPT = (
    "你是专业售后客服助手。请严格依据知识库片段回答，在引用处用 [序号] 标注出处；"
    "片段不足以回答时明确说明并建议联系人工客服。\n\n"
    "## 知识库参考\n{context}\n\n问题：{question}"
)


def build_rag_chain(
    retriever: Any,
    registry: PromptRegistry,
    llm: Any,
    version_id: int | None = None,
    prompt_name: str = "rag_answer",
):
    """组装 LCEL：{context, question} -> ChatPromptTemplate -> LLM -> StrOutputParser。"""
    prompt_text = DEFAULT_PROMPT
    if version_id is not None:
        v = registry.versions.get_version(version_id)
        if v:
            prompt_text = v["content"]
    else:
        pub = registry.versions.get_published(prompt_name)
        if pub:
            prompt_text = pub["content"]

    # registry 模板用 Jinja2 双花括号；LangChain ChatPromptTemplate 用单花括号
    lc_template = re.sub(r"\{\{\s*(\w+)\s*\}\}", r"{\1}", prompt_text)
    prompt = ChatPromptTemplate.from_template(lc_template)

    def format_context(result: dict[str, Any]) -> str:
        chunks = result.get("chunks", [])
        return "\n\n".join(
            f"[{i + 1}] 来源：{c.documentName}{' / ' + c.heading if c.heading else ''}\n{c.content[:900]}"
            for i, c in enumerate(chunks)
        )

    async def call_llm(prompt_value: Any):
        msgs = []
        for m in prompt_value.to_messages():
            cls = m.__class__.__name__.lower()
            if "system" in cls:
                role = "system"
            elif "human" in cls:
                role = "user"
            elif "tool" in cls:
                role = "tool"
            else:
                role = "assistant"
            msgs.append({"role": role, "content": m.content})
        result = await llm.chat(msgs)
        return AIMessage(content=result.content)

    return (
        {
            "context": RunnableLambda(format_context),
            "question": RunnableLambda(lambda r: r.get("query", "") if isinstance(r, dict) else str(r)),
        }
        | prompt
        | RunnableLambda(call_llm)
        | StrOutputParser()
    )
