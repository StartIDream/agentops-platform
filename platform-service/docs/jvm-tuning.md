# JVM 调优记录（阶段 C）

> 状态：**参数与理由已落地，压测前后数据待补**。当前开发环境没有 JDK/Maven 之外的压测工具链，
> 也没有 MySQL/Redis/RabbitMQ 容器，因此不编造 P95 / GC 频率数字。按要求「宁少而深」，
> 先把可验证的参数和测法写清，等有压测环境再回填真实数据。

## 1. 线程池参数（已落地代码，可单测）

`platform-common/src/main/java/com/agentops/common/concurrency/ThreadPoolConfig.java`

| 参数 | 值 | 理由 |
|---|---|---|
| corePoolSize | 8 | 对应 BM25 + 向量两路召回，留出 CPU 给其他请求 |
| maxPoolSize | 16 | 突发流量扩容上限，避免无限建线程 |
| queueCapacity | 200 | **有界队列**，防止无界队列导致 OOM |
| RejectedExecutionHandler | CallerRunsPolicy | 过载时**反压**调用方而非丢弃任务 |
| waitForTasksToCompleteOnShutdown | true | 优雅停机，不丢正在跑的召回 |
| awaitTerminationSeconds | 20 | 停机等待上限 |

为什么不直接用 `Executors.newFixedThreadPool()`：它默认用无界 `LinkedBlockingQueue`，
高并发下任务堆积会打爆堆内存。显式参数能在面试中讲清「为什么这么设」。

## 2. GC 日志与堆参数（生产建议，未实测）

```bash
java -Xms512m -Xmx512m \
  -XX:+UseG1GC \
  -XX:MaxGCPauseMillis=200 \
  -Xlog:gc*:file=gc.log:time,uptime,level,tags:filecount=5,filesize=10m \
  -jar platform-gateway/target/platform-gateway-0.1.0-SNAPSHOT.jar
```

- `-Xms = -Xmx`：固定堆，避免运行时扩缩容抖动。
- `UseG1GC` + `MaxGCPauseMillis=200`：面向响应延迟，配合 SSE 长连接。
- `-Xlog:gc*`：结构化 GC 日志，供 GCViewer / GCeasy 分析 Young GC 频率与 Full GC 毛刺。

## 2.5 阶段 D · OTel javaagent 无侵入挂载

Java 网关用 `-javaagent` 无侵入挂载 OTel agent，无需改一行业务代码即可让 Spring MVC /
RestTemplate / JDBC 自动产生 Span，并接入 W3C `traceparent` 贯通链路。

```bash
# 方式一：启动脚本（首次自动下载 javaagent，已 gitignore 到 scripts/.agent/）
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317 ./scripts/start-with-otel.sh

# 方式二：显式 -javaagent（可叠加上面的 GC 参数）
java -javaagent:scripts/.agent/opentelemetry-javaagent.jar \
  -Dotel.service.name=platform-gateway \
  -Dotel.exporter.otlp.endpoint=http://localhost:4317 \
  -jar platform-gateway/target/platform-gateway-0.1.0-SNAPSHOT.jar
```

- `service.name=platform-gateway`，与 Node(`agentops-node`)、Python(`agentops-ai-service`)
  在 Jaeger 里呈现为同一条 Trace 的三段 Span；
- **降级路径保留**：未装 javaagent 或未配 endpoint 时，`TraceIdInterceptor` 仍独立生成 /
  透传 traceparent（见 platform-common），保证链路不因缺 agent 而断裂；
- `docker compose --profile observability up -d platform-gateway` 使用带 agent 的镜像；
- javaagent 默认关闭 metrics/logs exporter，避免与 Prometheus 业务指标重复；如需 JVM 指标
  可设 `OTEL_METRICS_EXPORTER=otlp`。

## 3. 待回填的压测数据（占位，禁止编造）

| 场景 | 串行 P95 | 并行 P95 | Young GC 频率 | Full GC | 堆峰值 |
|---|---|---|---|---|---|
| 100 并发混合检索 | 待测 | 待测 | 待测 | 待测 | 待测 |
| 100 并发 SSE 长连接 | 待测 | 待测 | 待测 | 待测 | 待测 |

测法：wrk / JMeter → 开 `-Xlog:gc*` → 对比 `ParallelRetrievalService` 开关前后的 P95，
用 MAT 分析大对象（向量 BLOB / 批量评测结果集）。数据回填后本节删去「待测」。

## 4. HTTP / TCP 要点

- SSE 长连接：Nginx `proxy_buffering off`、`proxy_read_timeout 300s`；
- 连接池复用率与 TIME_WAIT 在压测中观察，`SO_REUSEADDR` 配合端口快速重建；
- HTTP/1.1 与 HTTP/2 在 100 并发 SSE 下的差异待实测。
