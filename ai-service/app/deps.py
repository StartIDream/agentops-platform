"""全局依赖：单例装配（启动时初始化一次）。"""
from __future__ import annotations

from dataclasses import dataclass, field

from .chains.judge_chain import JudgeChain
from .chains.llm import LLMClient
from .core.config import settings
from .core.otel import setup_otel
from .graphs.agent_graph import AgentGraph
from .prompts.experiments import PromptExperiments
from .prompts.registry import PromptRegistry
from .prompts.store import PromptStore
from .prompts.versioning import PromptVersioning
from .rag.retriever import HybridRetriever
from .rag.store import RagStore


@dataclass
class Services:
    settings: object
    prompt_store: PromptStore
    versioning: PromptVersioning
    registry: PromptRegistry
    experiments: PromptExperiments
    rag_store: RagStore
    retriever: HybridRetriever
    llm: LLMClient
    judge: JudgeChain
    graph: AgentGraph
    otel_enabled: bool = False
    sessions: dict = field(default_factory=dict)


_services: Services | None = None


def get_services() -> Services:
    global _services
    if _services is None:
        otel_enabled = setup_otel(
            settings.otel_exporter_otlp_endpoint,
            service_name="agentops-ai-service",
        )
        prompt_store = PromptStore(settings.db_file)
        versioning = PromptVersioning(prompt_store)
        registry = PromptRegistry(versioning)
        experiments = PromptExperiments(prompt_store, versioning, settings)
        rag_store = RagStore(settings.db_file.with_name("ai-rag.db"))
        retriever = HybridRetriever(rag_store)
        llm = LLMClient(settings)
        judge = JudgeChain(llm, registry, settings)
        graph = AgentGraph(
            llm=llm,
            retriever=retriever,
            registry=registry,
            redis_url=settings.redis_url,
        )
        _services = Services(
            settings=settings,
            prompt_store=prompt_store,
            versioning=versioning,
            registry=registry,
            experiments=experiments,
            rag_store=rag_store,
            retriever=retriever,
            llm=llm,
            judge=judge,
            graph=graph,
            otel_enabled=otel_enabled,
        )
    return _services


def reset_services() -> None:
    """测试用：重置单例。"""
    global _services
    _services = None
