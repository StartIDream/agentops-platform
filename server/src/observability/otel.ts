/**
 * 阶段 D · Node 侧 OpenTelemetry 初始化与 W3C traceparent 工具。
 *
 * 设计要点：
 * - 只在配置 OTEL_EXPORTER_OTLP_ENDPOINT 时启动 SDK 并导出，未配置时全部 no-op，
 *   保证现有 CI / 本地无 collector 环境零开销、零外部依赖。
 * - 自动插桩（express / http / fetch / undici）由 getNodeAutoInstrumentations 提供，
 *   使 Node 成为 Java → Node → Python 链路中的中间一跳。
 * - 自研 TraceService 的 tr_xxx ID 保留为业务视图；OTel 侧把该 ID 写成 span attribute，
 *   二者通过 attribute 关联而非替换。
 */
import { context, propagation, trace, type Span } from '@opentelemetry/api';
import { randomBytes } from 'node:crypto';

let started = false;
let sdk: { shutdown: () => Promise<void> } | null = null;

export function otelEnabled(): boolean {
  return started;
}

/**
 * 在业务模块被 import 之前调用（index.ts 顶层 await）。
 * 返回是否真正启用了 OTLP 导出。
 */
export async function startOtel(): Promise<boolean> {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const serviceName = process.env.OTEL_SERVICE_NAME || 'agentops-node';
  if (started || !endpoint) return started;

  try {
    const [
      { NodeSDK },
      { OTLPTraceExporter },
      { getNodeAutoInstrumentations },
      { Resource },
      { ATTR_SERVICE_NAME },
    ] = await Promise.all([
      import('@opentelemetry/sdk-node'),
      import('@opentelemetry/exporter-trace-otlp-grpc'),
      import('@opentelemetry/auto-instrumentations-node'),
      import('@opentelemetry/resources'),
      import('@opentelemetry/semantic-conventions'),
    ]);

    // RED 指标（延迟 P50/P95/P99、错误率、调用数）由 Collector 的 spanmetrics connector
    // 从 span 统一生成，三语言口径一致，避免各语言 SDK 版本差异导致指标不一致。
    const nodeSdk = new NodeSDK({
      resource: new Resource({ [ATTR_SERVICE_NAME]: serviceName }),
      traceExporter: new OTLPTraceExporter({ url: endpoint }),
      instrumentations: [
        getNodeAutoInstrumentations({
          // fs 插桩噪声大，对链路无价值，关闭
          '@opentelemetry/instrumentation-fs': { enabled: false },
        }),
      ],
    });
    nodeSdk.start();
    sdk = nodeSdk;
    started = true;
    console.log(`[otel] Node SDK started · service=${serviceName} · endpoint=${endpoint}`);
    return true;
  } catch (err) {
    // 依赖缺失或 collector 不可达不应阻断服务启动：降级为透传模式
    console.warn(
      '[otel] 初始化失败，降级为 traceparent 透传:',
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

/** 优雅关闭：把缓冲区内的 span/metric 冲刷完再退出。 */
export async function shutdownOtel(): Promise<void> {
  if (sdk) await sdk.shutdown();
  sdk = null;
  started = false;
}

/**
 * 生成出向 traceparent：
 * - SDK 已启用且存在合法 active span → 用 propagator 注入，天然继承 Java 传入的 traceId；
 * - 否则生成一个合法 W3C traceparent（随机 traceId/spanId，sampled=01）。
 */
export function outboundTraceparent(incoming?: string | string[]): string {
  const valid =
    typeof incoming === 'string' && /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[1f]$/i.test(incoming);
  if (started) {
    const active = trace.getActiveSpan();
    if (active && trace.isSpanContextValid(active.spanContext())) {
      const carrier: Record<string, string> = {};
      propagation.inject(context.active(), carrier);
      if (carrier.traceparent) return carrier.traceparent;
    }
  }
  if (valid) return incoming as string;
  const traceId = randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  return `00-${traceId}-${spanId}-01`;
}

/** 给当前 OTel span 打上自研 TraceID 等关联属性；无 SDK 时 no-op。 */
export function annotateSpan(attributes: Record<string, string | number | boolean>): void {
  if (!started) return;
  const span: Span | undefined = trace.getActiveSpan();
  if (!span || !span.isRecording()) return;
  for (const [key, value] of Object.entries(attributes)) span.setAttribute(key, value);
}

/** 在 OTel 侧创建一个子 span（用于把自研 span 映射进统一链路）。 */
export function withOtelSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: () => T | Promise<T>,
): T | Promise<T> {
  if (!started) return fn();
  return trace.getTracer('agentops-node').startActiveSpan(name, { attributes }, (span) => {
    try {
      const result = fn();
      if (result instanceof Promise) return result.finally(() => span.end()) as T | Promise<T>;
      span.end();
      return result;
    } catch (err) {
      span.end();
      throw err;
    }
  });
}
