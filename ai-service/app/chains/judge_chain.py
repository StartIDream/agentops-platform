"""LLM-as-Judge：四维评分 + 无 Key 时的启发式降级（对齐 Node EvalService）。"""
from __future__ import annotations

import json
import re

from ..core.config import Settings
from ..prompts.registry import PromptRegistry
from .llm import LLMClient


class JudgeChain:
    def __init__(self, llm: LLMClient, registry: PromptRegistry, settings: Settings) -> None:
        self.llm = llm
        self.registry = registry
        self.settings = settings

    @staticmethod
    def heuristic(question: str, expected: str, actual: str, citations: int = 0) -> dict:
        """与 Node EvalService.heuristicJudge 完全一致（权重 0.4/0.3/0.2/0.1）。"""
        def coverage(a: str, b: str) -> float:
            ta = set(re.findall(r"[a-zA-Z0-9]+|[\u4e00-\u9fff]{1,2}", a.lower()))
            tb = set(re.findall(r"[a-zA-Z0-9]+|[\u4e00-\u9fff]{1,2}", b.lower()))
            if not ta:
                return 0.5
            return len(ta & tb) / len(ta)

        correctness = coverage(expected, actual) if expected else (0.8 if len(actual) > 20 else 0.4)
        relevance = coverage(question, actual) * 0.5 + (0.5 if len(actual) > 20 else 0.2)
        hallucination = 0.9 if citations else (0.85 if "知识库" in actual else 0.7)
        tone = 0.9 if re.search(r"您好|请|感谢|随时|建议|抱歉", actual) else 0.7
        overall = 0.4 * correctness + 0.3 * relevance + 0.2 * hallucination + 0.1 * tone
        return {
            "correctness": round(min(1, correctness), 3),
            "relevance": round(min(1, relevance), 3),
            "hallucination": hallucination,
            "tone": tone,
            "overall": round(min(1, overall), 3),
            "reason": "启发式降级评分（与 Node 侧同算法，保证双引擎对比公平）",
            "judgeMode": "heuristic",
        }

    async def score(self, question: str, expected: str, actual: str, citations: int = 0) -> dict:
        if self.llm.is_mock:
            return self.heuristic(question, expected, actual, citations)
        try:
            prompt = self.registry.render_version(
                self.registry.versions.get_published("judge")["id"],
                {"question": question, "expected": expected, "actual": actual},
            )
            result = await self.llm.chat([{"role": "user", "content": prompt}])
            data = json.loads(PromptRegistry.sanitize(result.content))
            correctness = float(data.get("correctness", 0))
            relevance = float(data.get("relevance", 0))
            hallucination = float(data.get("hallucination", 0))
            tone = float(data.get("tone", 0))
            return {
                "correctness": correctness,
                "relevance": relevance,
                "hallucination": hallucination,
                "tone": tone,
                "overall": round(
                    0.4 * correctness + 0.3 * relevance + 0.2 * hallucination + 0.1 * tone, 4
                ),
                "reason": str(data.get("reason", "")),
                "judgeMode": "llm",
            }
        except Exception:
            return self.heuristic(question, expected, actual)
