"""阶段 D · W3C traceparent 续接 + OpenTelemetry trace/metric 导出。

跨语言链路：Java 拦截器注入 traceparent → Node propagator 透传 → Python 从这里
**恢复为 remote parent span context**，因此 FastAPI / LangGraph 的 OTel span 与
Java/Node 共用同一个 32-hex traceId，在 Jaeger 里呈现为一条完整瀑布图。

未配置 OTEL_EXPORTER_OTLP_ENDPOINT 时全部降级为 no-op（Span / Metric 均空操作），
保证 CI 与离线演示零外部依赖。
"""
from __future__ import annotations

import logging
import re
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator, Mapping

logger = logging.getLogger(__name__)

TRACEPARENT_RE = re.compile(
    r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$", re.IGNORECASE
)

current_trace_id: ContextVar[str] = ContextVar("current_trace_id", default="")

_enabled = False
_propagator = None
_meter = None
_metrics: dict[str, object] = {}


def parse_traceparent(value: str | None) -> tuple[str, str] | None:
    """解析 W3C traceparent，返回 (trace_id, parent_span_id)。sampled=00 视为未采样。"""
    if not value:
        return None
    m = TRACEPARENT_RE.match(value.strip())
    if not m:
        return None
    flags = m.group(3).lower()
    if flags == "00":
        return None
    return m.group(1).lower(), m.group(2).lower()


def make_traceparent(trace_id: str, span_id: str, sampled: bool = True) -> str:
    return f"00-{trace_id}-{span_id}-{'01' if sampled else '00'}"


def otel_enabled() -> bool:
    return _enabled


def setup_otel(endpoint: str, service_name: str = "ai-service") -> bool:
    """配置 OTLP trace/metric 导出 + W3C propagator。返回是否成功启用。"""
    global _enabled, _propagator, _meter, _metrics
    if not endpoint:
        logger.info("[otel] 未配置 OTLP endpoint，仅透传 traceparent")
        return False
    try:
        from opentelemetry import metrics, trace
        from opentelemetry.exporter.otlp.proto.grpc.metric_exporter import OTLPMetricExporter
        from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
        from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
        from opentelemetry.sdk.metrics import MeterProvider
        from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        resource = Resource.create({"service.name": service_name})
        provider = TracerProvider(resource=resource)
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=endpoint)))
        trace.set_tracer_provider(provider)

        reader = PeriodicExportingMetricReader(
            OTLPMetricExporter(endpoint=endpoint), export_interval_millis=5000
        )
        metrics.set_meter_provider(MeterProvider(resource=resource, metric_readers=[reader]))
        _meter = metrics.get_meter("agentops.ai-service")

        _metrics = {
            "requests": _meter.create_counter(
                "agentops.requests", description="Chat requests by status"
            ),
            "latency": _meter.create_histogram(
                "agentops.request.duration_ms", unit="ms", description="End-to-end latency"
            ),
            "tokens": _meter.create_counter(
                "agentops.tokens", description="LLM token usage"
            ),
            "cost": _meter.create_histogram(
                "agentops.token.cost_cny", unit="CNY", description="Estimated cost per request"
            ),
            "guardrail": _meter.create_counter(
                "agentops.guardrail.intercepts", description="Guardrail hits by stage/action"
            ),
            "tools": _meter.create_counter(
                "agentops.tool.calls", description="Tool invocations by status"
            ),
        }
        _propagator = TraceContextTextMapPropagator()
        _enabled = True
        logger.info("[otel] OTLP 导出已启用: %s · service=%s", endpoint, service_name)
        return True
    except Exception as exc:  # 依赖缺失或网络异常时降级为透传
        logger.warning("[otel] 初始化失败，降级为仅透传: %s", exc)
        _enabled = False
        return False


def extract_context(headers: Mapping[str, str]):
    """从入站 header 恢复 OTel context（含 remote parent span）。未启用返回 None。"""
    if not _enabled or _propagator is None:
        return None
    try:
        return _propagator.extract(carrier=dict(headers))
    except Exception:
        return None


def inject_context(headers: dict[str, str]) -> None:
    """把当前 active span 写回出向 header（W3C traceparent）。"""
    if not _enabled or _propagator is None:
        return
    try:
        _propagator.inject(carrier=headers)
    except Exception:
        pass


def record(metric: str, amount: float = 1, **attributes) -> None:
    """记录业务指标；未启用 OTel 时 no-op。"""
    instrument = _metrics.get(metric)
    if instrument is None:
        return
    try:
        instrument.add(amount, attributes)  # type: ignore[attr-defined]
    except Exception:
        pass


@contextmanager
def span(name: str, attributes: dict | None = None) -> Iterator[None]:
    """OTel span context manager；未启用时是 no-op。"""
    if not _enabled:
        yield None
        return
    from opentelemetry import trace

    tracer = trace.get_tracer("agentops.ai-service")
    with tracer.start_as_current_span(name, attributes=attributes or {}):
        yield None
