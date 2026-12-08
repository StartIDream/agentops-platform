"""阶段 D：W3C traceparent 解析与同 traceId 透传（跨语言链路的 Python 一跳）。"""
from app.core.otel import make_traceparent, parse_traceparent


def test_parse_valid_traceparent():
    tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
    assert parse_traceparent(tp) == ("4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7")


def test_parse_uppercase_normalizes_to_lowercase():
    tp = "00-4BF92F3577B34DA6A3CE929D0E0E4736-00F067AA0BA902B7-01"
    trace_id, span_id = parse_traceparent(tp)
    assert trace_id == trace_id.lower() and span_id == span_id.lower()


def test_parse_rejects_unsampled_and_malformed():
    assert parse_traceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00") is None
    assert parse_traceparent("garbage") is None
    assert parse_traceparent(None) is None


def test_java_to_python_keeps_same_trace_id():
    """Java 网关注入的 traceId 必须在 Python 侧解析后原样保留。"""
    trace_id = "a" * 32
    inbound = make_traceparent(trace_id, "b" * 16)
    parsed = parse_traceparent(inbound)
    assert parsed is not None
    assert parsed[0] == trace_id
    # Python 生成子 span 的 traceparent 时沿用同一 traceId
    outbound = make_traceparent(parsed[0], "c" * 16)
    assert parse_traceparent(outbound)[0] == trace_id


def test_otel_remote_parent_chain():
    """真实 OTel SDK：Java remote parent → HTTP span → LangGraph child 三层同 traceId。"""
    from opentelemetry import trace
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
    from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

    exporter = InMemorySpanExporter()
    provider = TracerProvider(resource=Resource.create({"service.name": "verify"}))
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    # 全局 tracer provider 在测试进程内本用例独占；恢复避免污染其它用例
    original = trace.get_tracer_provider()
    trace.set_tracer_provider(provider)
    try:
        ctx = TraceContextTextMapPropagator().extract(
            carrier={"traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"}
        )
        tracer = trace.get_tracer("verify")
        with tracer.start_as_current_span("HTTP POST", context=ctx) as http:
            http_id = http.get_span_context().span_id
            with tracer.start_as_current_span("langgraph.guardrail.input"):
                pass
        by_name = {s.name: s for s in exporter.get_finished_spans()}
        http_span = by_name["HTTP POST"]
        child_span = by_name["langgraph.guardrail.input"]
        assert format(http_span.context.trace_id, "032x") == "4bf92f3577b34da6a3ce929d0e0e4736"
        assert format(child_span.context.trace_id, "032x") == "4bf92f3577b34da6a3ce929d0e0e4736"
        assert child_span.parent.span_id == http_id
        assert http_span.parent.span_id == int("00f067aa0ba902b7", 16)
    finally:
        trace.set_tracer_provider(original)
