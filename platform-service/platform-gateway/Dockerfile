# 阶段 D · Java 网关镜像：无侵入挂载 OTel javaagent
# 构建（在 platform-service 根目录）：
#   mvn -B -DskipTests package
#   docker build -f platform-gateway/Dockerfile -t agentops-platform-gateway .
ARG JAVA_IMAGE=eclipse-temurin:17-jre-jammy
ARG OTEL_JAVAAGENT_VERSION=v2.7.0

FROM eclipse-temurin:17-jre-jammy AS agent-fetch
ARG OTEL_JAVAAGENT_VERSION
RUN curl -fL --retry 3 -o /opentelemetry-javaagent.jar \
    "https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases/download/${OTEL_JAVAAGENT_VERSION}/opentelemetry-javaagent.jar"

FROM ${JAVA_IMAGE}
WORKDIR /app
COPY --from=agent-fetch /opentelemetry-javaagent.jar /app/opentelemetry-javaagent.jar
COPY platform-gateway/target/platform-gateway-0.1.0-SNAPSHOT.jar /app/platform-gateway.jar

ENV OTEL_SERVICE_NAME=platform-gateway
ENV OTEL_TRACES_EXPORTER=otlp
ENV OTEL_METRICS_EXPORTER=none
ENV OTEL_LOGS_EXPORTER=none

EXPOSE 8081
# -javaagent 无侵入挂载：Spring MVC / RestTemplate / JDBC 自动产生 Span，
# TraceIdInterceptor 在无需 agent 时仍可独立透传 traceparent（降级路径保留）
ENTRYPOINT ["java", "-javaagent:/app/opentelemetry-javaagent.jar", "-jar", "/app/platform-gateway.jar"]
