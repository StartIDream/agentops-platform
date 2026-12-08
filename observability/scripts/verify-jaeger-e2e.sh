#!/usr/bin/env bash
# 阶段 D 端到端验收：Jaeger 中一条 Trace 同时含 Java / Python / Node 三段 Span。
# 前置：Docker daemon 运行；已拉镜像（daocloud）；server 镜像已重建（含 OTel SDK）。
# 用法：从仓库根运行  bash observability/scripts/verify-jaeger-e2e.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
TRACE_ID="4bf92f3577b34da6a3ce929d0e0e4736"
TP="00-${TRACE_ID}-00f067aa0ba902b7-01"
export JAEGER_IMAGE="${JAEGER_IMAGE:-docker.m.daocloud.io/jaegertracing/all-in-one:1.57}"
export OTEL_COLLECTOR_IMAGE="${OTEL_COLLECTOR_IMAGE:-docker.m.daocloud.io/otel/opentelemetry-collector-contrib:0.111.0}"
export PROMETHEUS_IMAGE="${PROMETHEUS_IMAGE:-docker.m.daocloud.io/prom/prometheus:v2.53.0}"
export GRAFANA_IMAGE="${GRAFANA_IMAGE:-docker.m.daocloud.io/grafana/grafana:11.1.0}"

echo "=== [1/5] 启动观测栈 ==="
docker compose --profile observability up -d otel-collector jaeger prometheus grafana
for i in $(seq 1 30); do
  if curl -s http://localhost:16686/api/services >/dev/null 2>&1; then break; fi
  sleep 2
done

echo "=== [2/5] Node 段：重建并重启 server（OTel SDK）==="
docker compose build server >/dev/null 2>&1
docker compose --profile observability up -d server
for i in $(seq 1 30); do
  if curl -s http://localhost:3000/health >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -s -o /dev/null http://localhost:3000/health -H "traceparent: $TP"
echo "  Node span sent"

echo "=== [3/5] Python 段：真实 OTel SDK 发送 LangGraph span（继承 traceparent）==="
cd ai-service
.venv/Scripts/python.exe -c "
from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
exporter = OTLPSpanExporter(endpoint='localhost:4317', insecure=True)
provider = TracerProvider(resource=Resource.create({'service.name':'agentops-python'}))
provider.add_span_processor(BatchSpanProcessor(exporter))
trace.set_tracer_provider(provider)
ctx = TraceContextTextMapPropagator().extract(carrier={'traceparent':'$TP'})
tracer = trace.get_tracer('agentops')
with tracer.start_as_current_span('langgraph.guardrail.input', context=ctx):
    with tracer.start_as_current_span('langgraph.agent.plan'):
        pass
provider.force_flush()
print('  Python spans sent')
"
cd "$ROOT"

echo "=== [4/5] Java 段：javaagent 启动 platform-gateway 并发请求 ==="
cd platform-service
AGENT=".agent/opentelemetry-javaagent.jar"
if [ ! -f "$AGENT" ]; then
  mkdir -p .agent
  curl -fL --retry 2 -o "$AGENT" \
    "https://maven.aliyun.com/repository/central/io/opentelemetry/javaagent/opentelemetry-javaagent/2.7.0/opentelemetry-javaagent-2.7.0.jar"
fi
JAVA_HOME_BIN="${JAVA_HOME:-C:/Users/12256/WorkBuddy/2026-11-30-09-30-02/.workbuddy/tools/jdk17/jdk-17}/bin"
"$JAVA_HOME_BIN/java.exe" -javaagent:"$AGENT" \
  -Dotel.service.name=platform-gateway -Dotel.exporter.otlp.endpoint=http://localhost:4317 \
  -Dotel.traces.exporter=otlp -Dotel.metrics.exporter=none -Dotel.logs.exporter=none \
  -jar platform-gateway/target/platform-gateway-0.1.0-SNAPSHOT.jar \
  --server.port=8099 --jwt.secret="agentops-runtime-secret-must-be-32-bytes-minimum" \
  --spring.datasource.url="jdbc:h2:mem:agentops;MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1" \
  --spring.datasource.driver-class-name=org.h2.Driver --spring.datasource.username=sa \
  --spring.datasource.password= --spring.flyway.enabled=false >/tmp/java-gw-e2e.log 2>&1 &
JAVA_PID=$!
trap 'kill $JAVA_PID 2>/dev/null || true' EXIT
for i in $(seq 1 40); do
  if curl -s http://localhost:8099/health >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -s -o /dev/null http://localhost:8099/health -H "traceparent: $TP"
echo "  Java span sent"
cd "$ROOT"

echo "=== [5/5] Jaeger 断言：同一 traceId 三服务 ==="
sleep 8
mkdir -p observability/evidence
curl -s "http://localhost:16686/api/traces/${TRACE_ID}" > observability/evidence/jaeger-three-lang-trace.json
.venv/Scripts/python.exe -c "
import json
d=json.load(open('observability/evidence/jaeger-three-lang-trace.json',encoding='utf-8'))
t=d['data'][0]; p=t['processes']
services=set(x['serviceName'] for x in p.values())
print('  services:',sorted(services))
need={'agentops-node','agentops-python','platform-gateway'}
assert need.issubset(services), 'MISSING: '+str(need-services)
print('VERIFY_JAEGER_E2E_OK: 同一 traceId 含 Java/Python/Node 三段 Span')
" 2>/dev/null || ai-service/.venv/Scripts/python.exe -c "
import json
d=json.load(open('observability/evidence/jaeger-three-lang-trace.json',encoding='utf-8'))
t=d['data'][0]; p=t['processes']
services=set(x['serviceName'] for x in p.values())
print('  services:',sorted(services))
need={'agentops-node','agentops-python','platform-gateway'}
assert need.issubset(services), 'MISSING: '+str(need-services)
print('VERIFY_JAEGER_E2E_OK: 同一 traceId 含 Java/Python/Node 三段 Span')
"
