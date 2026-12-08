import { nanoid } from 'nanoid';
import {
  calculateCostCny,
  modelPricingRepository,
} from '../../db/repositories/ModelPricingRepository.js';
import { traceRepository } from '../../db/repositories/TraceRepository.js';
import { withOtelSpan } from '../../observability/otel.js';
import { traceStorage, type TraceContextValue } from './TraceContext.js';

export interface SpanFinishExtra {
  tokenPrompt?: number;
  tokenCompletion?: number;
  output?: unknown;
  error?: string;
}

export interface SpanHandle {
  readonly id: string;
  finish: (extra?: SpanFinishExtra) => void;
  /** 在子上下文中执行 fn：其间创建的 Span 自动成为本 Span 的子节点 */
  run: <T>(fn: () => T | Promise<T>) => T | Promise<T>;
}

export type SpanKind = 'llm' | 'tool' | 'retrieval' | 'memory' | 'guardrail' | 'agent';

export class Tracer {
  start(input: {
    tenantId: string;
    conversationId?: string | null;
    agentId?: string | null;
    userId?: string | null;
    inputText: string;
    trigger?: 'user' | 'api' | 'eval';
  }): TraceContextValue {
    const traceId = `tr_${nanoid(12)}`;
    traceRepository.create({
      id: traceId,
      tenantId: input.tenantId,
      conversationId: input.conversationId ?? null,
      agentId: input.agentId ?? null,
      userId: input.userId ?? null,
      trigger: input.trigger ?? 'user',
      inputText: input.inputText,
    });
    return { traceId, tenantId: input.tenantId };
  }

  run<T>(ctx: TraceContextValue, fn: () => T | Promise<T>): T | Promise<T> {
    return traceStorage.run(ctx, fn);
  }

  /**
   * 创建一个 Span。parent 从 ALS 中的 currentSpanId 自动推导。
   * @param startOffsetMs 相对 Trace 起点的偏移，用于瀑布图定位
   * @param input 记录到 spans.input，便于回放
   */
  span(name: string, kind: SpanKind, startOffsetMs = 0, input?: unknown): SpanHandle {
    const ctx = traceStorage.getStore();
    const spanId = `sp_${nanoid(12)}`;
    const started = Date.now();
    if (ctx) {
      traceRepository.createSpan({
        id: spanId,
        traceId: ctx.traceId,
        parentSpanId: ctx.currentSpanId ?? null,
        name,
        kind,
        startOffsetMs,
        inputJson: JSON.stringify(input ?? {}),
      });
    }
    return {
      id: spanId,
      finish: (extra: SpanFinishExtra = {}) => {
        if (!ctx) return;
        traceRepository.finishSpan({
          id: spanId,
          durationMs: Date.now() - started,
          tokenPrompt: extra.tokenPrompt ?? 0,
          tokenCompletion: extra.tokenCompletion ?? 0,
          outputJson: extra.output !== undefined ? JSON.stringify(extra.output) : '{}',
          status: extra.error ? 'error' : 'ok',
          error: extra.error ?? null,
        });
      },
      run: <T>(fn: () => T | Promise<T>): T | Promise<T> => {
        const businessRun = <R>(inner: () => R | Promise<R>) =>
          traceStorage.run(
            ctx
              ? { ...ctx, currentSpanId: spanId }
              : { traceId: '', tenantId: '', currentSpanId: spanId },
            inner,
          );
        // 阶段 D：把自研 Span 映射为 OTel 子 Span；未启用 OTel 时 withOtelSpan 为 no-op。
        // 自研 traceId 作为 attribute 关联业务视图（TraceService）与标准采集层（Jaeger）。
        return withOtelSpan(name, { 'agentops.kind': kind, 'agentops.span_id': spanId }, () =>
          businessRun(fn),
        );
      },
    };
  }

  finish(
    traceId: string,
    outputText: string,
    usage: { promptTokens: number; completionTokens: number },
    latencyMs: number,
    status: 'success' | 'error' = 'success',
    error?: string,
    modelName?: string | null,
    tenantId = 'demo',
  ): number {
    const pricing = modelPricingRepository.get(modelName, tenantId);
    const costCny = calculateCostCny(usage, pricing);
    traceRepository.finish({
      traceId,
      status,
      outputText,
      latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      costCny,
      modelName: modelName ?? null,
      error: error ?? null,
    });
    return costCny;
  }
}

export const tracer = new Tracer();
