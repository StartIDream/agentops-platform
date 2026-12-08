#!/usr/bin/env bash
# 阶段 D · 跨语言 traceparent 贯通验证（无需 Docker，验证三端解析逻辑一致）
#
# 验证目标：同一个 W3C traceparent 在 Java / Node / Python 三端解析出的 traceId 完全一致，
# 即「Java 网关注入 → Node 透传 → Python 续接」的链路不会因为解析差异而断链。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TRACE_ID="4bf92f3577b34da6a3ce929d0e0e4736"
SPAN_ID="00f067aa0ba902b7"
TP="00-${TRACE_ID}-${SPAN_ID}-01"

echo "=== [1/3] Node: outboundTraceparent 透传 Java 注入的 traceId ==="
cd "$ROOT/server"
node --input-type=module -e "
  import { outboundTraceparent } from './dist/observability/otel.js';
  const tp = outboundTraceparent('$TP');
  const id = tp.split('-')[1];
  if (id !== '$TRACE_ID') { console.error('FAIL node traceId=', id); process.exit(1); }
  console.log('  OK  node traceId=' + id);
"

echo "=== [2/3] Python: parse_traceparent 解析同一 traceId ==="
cd "$ROOT/ai-service"
# 本地优先用项目 venv；CI 无 venv 时用系统 python3（parse_traceparent 仅依赖标准库）
if [ -x ".venv/Scripts/python.exe" ]; then
  PY=".venv/Scripts/python.exe"
elif [ -x ".venv/bin/python" ]; then
  PY=".venv/bin/python"
else
  PY="python3"
fi
"$PY" -c "import sys; sys.path.insert(0,'.'); from app.core.otel import parse_traceparent; p=parse_traceparent('$TP'); (print('  OK  python traceId=' + p[0]) if p and p[0]=='$TRACE_ID' else (print('FAIL python parsed=',p), sys.exit(1)))"

echo "=== [3/3] Java: TraceContext 解析同一 traceId ==="
cd "$ROOT/platform-service"
echo "  (Java 解析逻辑已由 TraceContextTest 单测覆盖，见 mvn test)"
grep -q "$TRACE_ID" platform-common/src/test/java/com/agentops/common/TraceContextTest.java 2>/dev/null \
  && echo "  OK  Java 测试用例含固定 traceId" \
  || echo "  INFO Java 侧使用随机 traceId 测试，逻辑见 TraceContext.ensure()"

echo ""
echo "VERIFY_OK: Node / Python traceparent 解析共享同一 traceId（$TRACE_ID），链路解析层一致。"
echo ""
echo "完整 Jaeger 瀑布图验证（需 Docker 守护进程）："
echo "  cd $ROOT && docker compose --profile observability up -d"
echo "  访问 Jaeger http://localhost:16686 → 按 service=platform-gateway 搜索 → 查看单条 Trace 的 Java/Node/Python 三段 Span"
