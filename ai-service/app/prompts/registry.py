"""Jinja2 模板渲染 + 变量必填校验 + 版本选择（prod/canary/A-B）。"""
from __future__ import annotations

import re
from typing import Any

from jinja2 import Environment, StrictUndefined, TemplateError, meta

from .versioning import PromptVersioning

_env = Environment(undefined=StrictUndefined, autoescape=False, keep_trailing_newline=True)


class MissingVariableError(ValueError):
    pass


class PromptRegistry:
    def __init__(self, versioning: PromptVersioning) -> None:
        self.versions = versioning

    @staticmethod
    def extract_variables(content: str) -> list[str]:
        return sorted(meta.find_undeclared_variables(_env.parse(content)))

    def render(self, content: str, variables: dict[str, Any]) -> str:
        declared = self.extract_variables(content)
        missing = [v for v in declared if v not in variables]
        if missing:
            raise MissingVariableError(f"缺少必填变量: {', '.join(missing)}")
        try:
            return _env.from_string(content).render(**variables)
        except TemplateError as exc:
            raise ValueError(f"模板渲染失败: {exc}") from exc

    def render_version(self, version_id: int, variables: dict[str, Any]) -> str:
        v = self.versions.get_version(version_id)
        if not v:
            raise KeyError(f"Prompt 版本不存在: {version_id}")
        return self.render(v["content"], variables)

    def resolve(
        self,
        name: str,
        variables: dict[str, Any],
        version_id: int | None = None,
        experiment_id: int | None = None,
        experiments: Any = None,
        request_id: str | None = None,
    ) -> tuple[str, int | None, str | None]:
        """返回 (渲染后文本, 实际版本 id, 命中的实验变体 A/B)。

        优先级：显式 version_id > 实验分流 > prod 版本。
        """
        chosen = None
        variant = None
        if version_id is not None:
            chosen = self.versions.get_version(version_id)
        elif experiment_id is not None and experiments is not None:
            assignment = experiments.assign(experiment_id, request_id)
            if assignment:
                chosen = self.versions.get_version(assignment["version_id"])
                variant = assignment["variant"]
        if chosen is None:
            chosen = self.versions.get_published(name)
        if chosen is None:
            raise KeyError(f"Prompt 模板无可用版本: {name}")
        return self.render(chosen["content"], variables), chosen["id"], variant

    @staticmethod
    def sanitize(text: str) -> str:
        """去除模型输出中常见的代码块围栏，便于 JSON 解析。"""
        return re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.IGNORECASE)
