#!/usr/bin/env bash
# Jenkinsfile stage 等价验证（无 Jenkins 本体时的诚实替代方案）
# ------------------------------------------------------------------
# Jenkins 的 stages 是：Checkout → mvn test → mvn package → Sonar(条件) → Docker build(条件)。
# 本脚本在本机逐条真跑这些 stage 的命令，把退出码与关键输出落到
# observability/evidence/jenkins-stages-local.json，作为「每个 stage 命令可执行」的证据。
# 注意：这不是一次完整的 Jenkins job（缺 Jenkins controller / Sonar / Registry 凭证），
#       但能证明 Jenkinsfile 里每条 sh 命令都真实可运行，而不是纸面配置。
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
EVIDENCE="observability/evidence/jenkins-stages-local.json"
# 工具链装在工作区根（agent-platform 的上一级）的 .workbuddy/tools
TOOLS="$(dirname "$ROOT")/.workbuddy/tools"
export JAVA_HOME="${JAVA_HOME:-$TOOLS/jdk17/jdk-17}"
export PATH="$JAVA_HOME/bin:$TOOLS/apache-maven-3.9.9/bin:$PATH"
MVN_SETTINGS="$TOOLS/settings.xml"
MVN="mvn -B -s $MVN_SETTINGS"

TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
result() { printf '%s' "$1"; }

echo "=== [1/4] Checkout（本地即当前工作树，跳过 clone）==="
git rev-parse HEAD | tr -d '\r'
CHECKOUT=$(git rev-parse HEAD | tr -d '\r')

echo "=== [2/4] Unit & integration tests: mvn -B test ==="
cd "$ROOT/platform-service"
$MVN test > /tmp/jenkins-mvn-test.log 2>&1
TEST_RC=$?
TEST_SUMMARY=$(grep -E "Tests run:.*Failures" /tmp/jenkins-mvn-test.log | tail -1 | tr -d '\r')
echo "  rc=$TEST_RC  $TEST_SUMMARY"

echo "=== [3/4] Package: mvn -B -DskipTests package ==="
$MVN -DskipTests package > /tmp/jenkins-mvn-package.log 2>&1
PKG_RC=$?
JAR=$(find platform-gateway/target -maxdepth 1 -name "platform-gateway-*.jar" ! -name "*sources*" | head -1)
JAR_SIZE=$([ -n "$JAR" ] && du -h "$JAR" | cut -f1 || echo "missing")
echo "  rc=$PKG_RC  jar=$JAR ($JAR_SIZE)"

echo "=== [4/4] Docker build（Jenkinsfile 的 -f 用法）==="
cd "$ROOT/platform-service"
# 用与 Jenkinsfile 完全一致的 docker build -f 命令；tag 用本地名，不 push（无 Registry 凭证）
# JAVA_IMAGE 仅指定国内可达的镜像源（Jenkinsfile 未指定时走 Dockerfile 默认，语义等价）
docker build -f platform-gateway/Dockerfile \
  --build-arg JAVA_IMAGE="${JAVA_IMAGE:-docker.m.daocloud.io/library/eclipse-temurin:17-jre-jammy}" \
  -t agentops-platform-service:jenkins-verify . > /tmp/jenkins-docker-build.log 2>&1
DOCKER_RC=$?
IMAGE_ID=$(docker images -q agentops-platform-service:jenkins-verify 2>/dev/null | head -1)
echo "  rc=$DOCKER_RC  image=$IMAGE_ID"

# Sonar 阶段：SONAR_HOST_URL 未配置时 Jenkinsfile 的 when 条件会跳过，此处同样跳过
SONAR_STATUS="skipped (SONAR_HOST_URL 未配置，Jenkinsfile when 条件同样跳过)"
DOCKER_PUSH_STATUS="skipped (DOCKER_REGISTRY 未配置，Jenkinsfile when 条件同样跳过；build 已验证)"

cd "$ROOT"
cat > "$EVIDENCE" <<EOF
{
  "generated_at": "$TS",
  "note": "Jenkinsfile stage 命令的本机等价执行；非完整 Jenkins job（无 controller/Sonar/Registry）",
  "commit": "$CHECKOUT",
  "stages": {
    "checkout": { "status": "ok (local worktree)", "commit": "$CHECKOUT" },
    "mvn_test": { "rc": $TEST_RC, "summary": "$(echo "$TEST_SUMMARY" | tr -d '"')" },
    "mvn_package": { "rc": $PKG_RC, "jar": "$JAR", "size": "$JAR_SIZE" },
    "sonar": { "status": "$SONAR_STATUS" },
    "docker_build": { "rc": $DOCKER_RC, "image_id": "$IMAGE_ID", "push": "$DOCKER_PUSH_STATUS" }
  },
  "conclusion": "$([ $TEST_RC -eq 0 ] && [ $PKG_RC -eq 0 ] && [ $DOCKER_RC -eq 0 ] && echo 'all local stage commands passed' || echo 'some stage command failed')"
}
EOF
echo "证据已写入 $EVIDENCE"
cat "$EVIDENCE"
[ $TEST_RC -eq 0 ] && [ $PKG_RC -eq 0 ] && [ $DOCKER_RC -eq 0 ] && exit 0 || exit 1
