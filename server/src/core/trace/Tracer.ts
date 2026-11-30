import { nanoid } from 'nanoid';
import { db } from '../../db/client.js';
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
    db.prepare(`
      INSERT INTO traces (id, tenant_id, conversation_id, agent_id, user_id, channel, trigger, status, input_text, created_at)
      VALUES (?, ?, ?, ?, ?, 'web', ?, 'running', ?, datetime('now'))
    `).run(traceId, input.tenantId, input.conversationId ?? null, input.agentId ?? null,
      input.userId ?? null, input.trigger ?? 'user', input.inputText);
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
      const parentSpanId = ctx.currentSpanId ?? null;
      db.prepare(`
        INSERT INTO spans (id, trace_id, parent_span_id, name, kind, status,
          start_offset_ms, input, created_at)
        VALUES (?, ?, ?, ?, ?, 'ok', ?, ?, datetime('now'))
      `).run(spanId, ctx.traceId, parentSpanId, name, kind, startOffsetMs,
        JSON.stringify(input ?? {}));
    }
    return {
      id: spanId,
      finish: (extra: SpanFinishExtra = {}) => {
        if (!ctx) return;
        db.prepare(`
          UPDATE spans SET duration_ms = ?, token_prompt = ?, token_completion = ?,
            output = ?, status = ?, error = ? WHERE id = ?
        `).run(Date.now() - started, extra.tokenPrompt ?? 0, extra.tokenCompletion ?? 0,
          extra.output !== undefined ? JSON.stringify(extra.output) : '{}',
          extra.error ? 'error' : 'ok', extra.error ?? null, spanId);
      },
      run: <T>(fn: () => T | Promise<T>): T | Promise<T> =>
        traceStorage.run(ctx ? { ...ctx, currentSpanId: spanId } : { traceId: '', tenantId: '', currentSpanId: spanId }, fn),
    };
  }

  finish(traceId: string, outputText: string, usage: { promptTokens: number; completionTokens: number },
         latencyMs: number, status: 'success' | 'error' = 'success', error?: string): void {
    db.prepare(`
      UPDATE traces SET status = ?, output_text = ?, total_latency_ms = ?, token_prompt = ?,
        token_completion = ?, finished_at = datetime('now'), error = ? WHERE id = ?
    `).run(status, outputText, latencyMs, usage.promptTokens, usage.completionTokens, error ?? null, traceId);
  }
}

export const tracer = new Tracer();
