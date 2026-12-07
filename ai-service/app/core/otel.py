"""W3C traceparent 透传与可选 OpenTelemetry 初始化。

跨语言链路：Java 拦截器注入 traceparent → Node 透传 → Python 继续同一 TraceId。
未配置 OTLP endpoint 时只做透传，不产生导出开销。
"""
from __future__ import annotations

import logging
import re
from contextvars import ContextVar
from typing import Iterator

logger = logging.getLogger(__name__)

TRACEPARENT_RE = re.compile(
    r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$", re.IGNORECASE
)

current_trace_id: ContextVar[str] = ContextVar("current_trace_id", default="")


def parse_traceparent(value: str | None) -> tuple[str, str] | None:
    """解析 W3C traceparent，返回 (trace_id, parent_span_id)。"""
    if not value:
        return None
    m = TRACEPARENT_RE.match(value.strip())
    if not m:
        return None
    flags = m.group(3).lower()
    if flags == "00":
        return None  # 未采样
    return m.group(1).lower(), m.group(2).lower()


def make_traceparent(trace_id: str, span_id: str, sampled: bool = True) -> str:
    return f"00-{trace_id}-{span_id}-{'01' if sampled else '00'}"


def setup_otel(endpoint: str, service_name: str = "ai-service") -> bool:
    """配置 OTLP 导出。返回是否成功启用。"""
    if not endpoint:
        logger.info("[otel] 未配置 OTLP endpoint，仅透传 traceparent")
        return False
    try:
        from opentelemetry import trace
        from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        provider = TracerProvider(resource=Resource.create({"service.name": service_name}))
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=endpoint)))
        trace.set_tracer_provider(provider)
        logger.info("[otel] OTLP 导出已启用: %s", endpoint)
        return True
    except Exception as exc:  # 依赖缺失或网络异常时降级为透传
        logger.warning("[otel] 初始化失败，降级为仅透传: %s", exc)
        return False


def span(name: str, attributes: dict | None = None) -> Iterator[None]:
    """可选 Span：未启用 OTel 时是 no-op context manager。"""
    from contextlib import contextmanager

    @contextmanager
    def _noop() -> Iterator[None]:
        yield None

    try:
        from opentelemetry import trace

        tracer = trace.get_tracer(__name__)
        return tracer.start_as_current_span(name, attributes=attributes or {})
    except Exception:
        return _noop()
