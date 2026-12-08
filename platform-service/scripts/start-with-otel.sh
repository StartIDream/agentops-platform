#!/usr/bin/env bash
# 阶段 D · Java 网关无侵入挂载 OTel javaagent 启动脚本。
#
# 用法：
#   OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317 ./scripts/start-with-otel.sh
#
# 行为：
# - 首次运行自动下载 opentelemetry-javaagent.jar 到 scripts/.agent/（已 gitignore）；
# - 通过 -javaagent 挂载，Spring MVC / RestTemplate / WebClient 自动插桩；
# - OTEL_RESOURCE_ATTRIBUTES 写入 service.name=platform-gateway，
#   与 Node(agentops-node) / Python(agentops-ai-service) 在 Jaeger 里三段同图；
# - 未设置 OTEL_EXPORTER_OTLP_ENDPOINT 时仍挂载 agent，但 exporter 关闭（零外部依赖）。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
AGENT_DIR="$HERE/.agent"
AGENT_JAR="$AGENT_DIR/opentelemetry-javaagent.jar"
AGENT_VERSION="${OTEL_JAVAAGENT_VERSION:-2.7.0}"
JAR="$ROOT/platform-gateway/target/platform-gateway-0.1.0-SNAPSHOT.jar"
# Maven Central 镜像（比 GitHub Releases 在国内更稳定；版本号不带 v 前缀）
AGENT_URL="https://maven.aliyun.com/repository/central/io/opentelemetry/javaagent/opentelemetry-javaagent/${AGENT_VERSION}/opentelemetry-javaagent-${AGENT_VERSION}.jar"

if [ ! -f "$AGENT_JAR" ]; then
  echo "[otel-java] 下载 javaagent ${AGENT_VERSION} ..."
  mkdir -p "$AGENT_DIR"
  curl -fL --retry 3 -o "$AGENT_JAR" "$AGENT_URL"
fi
if [ ! -f "$JAR" ]; then
  echo "[otel-java] 未找到 $JAR，请先执行 mvn -DskipTests package" >&2
  exit 1
fi

export OTEL_SERVICE_NAME="${OTEL_SERVICE_NAME:-platform-gateway}"
export OTEL_EXPORTER_OTLP_ENDPOINT="${OTEL_EXPORTER_OTLP_ENDPOINT:-}"
export OTEL_TRACES_EXPORTER="${OTEL_TRACES_EXPORTER:-otlp}"
# 未配置 endpoint 时关闭导出，避免连不上 collector 产生噪音
if [ -z "$OTEL_EXPORTER_OTLP_ENDPOINT" ]; then
  export OTEL_TRACES_EXPORTER=none
  export OTEL_METRICS_EXPORTER=none
  export OTEL_LOGS_EXPORTER=none
fi

echo "[otel-java] service=$OTEL_SERVICE_NAME exporter=$OTEL_TRACES_EXPORTER endpoint=${OTEL_EXPORTER_OTLP_ENDPOINT:-none}"
exec java \
  ${JAVA_OPTS:-} \
  -javaagent:"$AGENT_JAR" \
  -jar "$JAR" \
  "$@"
