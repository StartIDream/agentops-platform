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

## 3. 压测数据（实测回填，2026-12-08）

测法：`python scripts/bench.py <url> <并发> <秒数>`（纯标准库 asyncio，无外部依赖）；
启动参数 `-Xlog:gc*:file=gc-bench.log:time,uptime,level,tags`；目标为 javaagent 版
platform-gateway 的 `GET /health`（H2 内存库，排除 DB I/O 噪声，纯 JVM + Web 栈基线）。

**实测结果（40 并发 × 20s）**：

| 指标 | 数值 |
|---|---|
| 总请求 / 成功 / 错误 | 72439 / 72439 / 0 |
| 吞吐 RPS | 3621.9 |
| P50 / P90 / P95 / P99 / Max | 10.35 / 15.15 / **17.51** / 25.67 / 105.29 ms |
| Young GC 次数 | 81（≈4 次/秒） |
| Full GC 次数 | **0** |
| GC 暂停 avg / p95 / max | 1.65 / 3.876 / 4.189 ms |

结论：默认 G1 + `MaxGCPauseMillis=200` 下，轻量 HTTP 路径 P95 17.51ms、无 Full GC、
GC 暂停远低于 200ms 目标，参数选择合理。

**补充实测（2026-12-09）：并行召回 vs 串行微基准**

`mvn -pl platform-common -am test -Dtest=ParallelRetrievalBenchIT -Dsurefire.failIfNoSpecifiedTests=false`
用两个各 sleep 12ms 的模拟 retriever 跑 200 次，对比 `CompletableFuture` 并行召回与串行：

| 指标 | 串行 | 并行 | 提升 |
|---|---|---|---|
| P95 延迟 | 26.91 ms | 14.94 ms | **1.80×** |

证据：`observability/evidence/parallel-retrieval-bench.json`。这是 JVM 层的方法级基准（对应方案 5.2②「压测对比串行/并行 P95」），与上方 `/health` 端到端压测互补；模拟 I/O 不代表真实检索耗时。

**诚实边界（仍未测部分）**：

| 场景 | 状态 |
|---|---|
| 100 并发混合检索（真实 BM25+向量 RRF） | 未测：需真实 RAG 语料 + MySQL/向量库，当前环境无向量库；已用上面的模拟 I/O 微基准替代量化并行收益 |
| 100 并发 SSE 长连接 | 未测：需完整 Agent 链路 + LLM，属 Node 侧而非 Java 网关 |
| 堆峰值 / MAT 大对象分析 | 未测：本机无 MAT 工具链；短压测 untriggered 堆压力 |
| HTTP/1.1 vs HTTP/2 在 100 并发 SSE 下的差异 | 未测：需完整 SSE 链路，同第 2 项 |

这些**没有编造数字**。原始数据见 `observability/evidence/`（`jvm-bench-40conc.json` / `jvm-gc-summary.json` / `parallel-retrieval-bench.json`）。

## 4. HTTP / TCP 要点

- SSE 长连接：Nginx `proxy_buffering off`、`proxy_read_timeout 300s`；
- 连接池复用率与 TIME_WAIT 在压测中观察，`SO_REUSEADDR` 配合端口快速重建；
- HTTP/1.1 与 HTTP/2 在 100 并发 SSE 下的差异未测（需完整 SSE 链路，见上方诚实边界表）。
