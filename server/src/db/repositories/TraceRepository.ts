import { BaseRepository } from './BaseRepository.js';

export interface CreateTraceInput {
  id: string;
  tenantId: string;
  conversationId?: string | null;
  agentId?: string | null;
  userId?: string | null;
  inputText: string;
  trigger?: 'user' | 'api' | 'eval';
}

export interface FinishTraceInput {
  traceId: string;
  status: 'success' | 'error';
  outputText: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costCny: number;
  modelName?: string | null;
  error?: string | null;
}

export interface TraceMetricRow {
  status: string;
  total_latency_ms: number;
  token_prompt: number;
  token_completion: number;
  cost_cny: number;
  model_name: string | null;
  created_at: string;
}

export type SpanRow = {
  id: string;
  parent_span_id: string | null;
  name: string;
  kind: string;
  status: string;
  start_offset_ms: number;
  duration_ms: number;
  input: string;
  output: string;
  token_prompt: number;
  token_completion: number;
  error: string | null;
};

/** traces / spans 的数据访问边界。 */
class TraceRepository extends BaseRepository {
  create(input: CreateTraceInput): void {
    this.execute(
      `INSERT INTO traces
      (id, tenant_id, conversation_id, agent_id, user_id, channel, trigger,
       status, input_text, created_at)
      VALUES (?, ?, ?, ?, ?, 'web', ?, 'running', ?, datetime('now'))`,
      input.id,
      input.tenantId,
      input.conversationId ?? null,
      input.agentId ?? null,
      input.userId ?? null,
      input.trigger ?? 'user',
      input.inputText,
    );
  }

  finish(input: FinishTraceInput): void {
    this.execute(
      `UPDATE traces SET status = ?, output_text = ?, total_latency_ms = ?,
      token_prompt = ?, token_completion = ?, cost_cny = ?, model_name = ?,
      finished_at = datetime('now'), error = ? WHERE id = ?`,
      input.status,
      input.outputText,
      input.latencyMs,
      input.promptTokens,
      input.completionTokens,
      input.costCny,
      input.modelName ?? null,
      input.error ?? null,
      input.traceId,
    );
  }

  createSpan(input: {
    id: string;
    traceId: string;
    parentSpanId: string | null;
    name: string;
    kind: string;
    startOffsetMs: number;
    inputJson: string;
  }): void {
    this.execute(
      `INSERT INTO spans
      (id, trace_id, parent_span_id, name, kind, status, start_offset_ms, input, created_at)
      VALUES (?, ?, ?, ?, ?, 'ok', ?, ?, datetime('now'))`,
      input.id,
      input.traceId,
      input.parentSpanId,
      input.name,
      input.kind,
      input.startOffsetMs,
      input.inputJson,
    );
  }

  finishSpan(input: {
    id: string;
    durationMs: number;
    tokenPrompt: number;
    tokenCompletion: number;
    outputJson: string;
    status: string;
    error: string | null;
  }): void {
    this.execute(
      `UPDATE spans SET duration_ms = ?, token_prompt = ?, token_completion = ?,
      output = ?, status = ?, error = ? WHERE id = ?`,
      input.durationMs,
      input.tokenPrompt,
      input.tokenCompletion,
      input.outputJson,
      input.status,
      input.error,
      input.id,
    );
  }

  list(tenantId: string, conversationId: string, limit: number, offset: number) {
    const where = conversationId ? 'tenant_id = ? AND conversation_id = ?' : 'tenant_id = ?';
    const params = conversationId ? [tenantId, conversationId] : [tenantId];
    const total = Number(
      this.queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM traces WHERE ${where}`, ...params)
        ?.n ?? 0,
    );
    const list = this.queryAll(
      `SELECT * FROM traces WHERE ${where}
      ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    return { list, total };
  }

  get(traceId: string, tenantId: string) {
    return this.queryOne('SELECT * FROM traces WHERE id = ? AND tenant_id = ?', traceId, tenantId);
  }

  listSpans(traceId: string): SpanRow[] {
    return this.queryAll<SpanRow>(
      'SELECT * FROM spans WHERE trace_id = ? ORDER BY start_offset_ms, rowid',
      traceId,
    );
  }

  listForMetrics(tenantId: string, days: number): TraceMetricRow[] {
    return this.queryAll<TraceMetricRow>(
      `SELECT status, total_latency_ms, token_prompt,
      token_completion, cost_cny, model_name, created_at
      FROM traces WHERE tenant_id = ? AND created_at >= datetime('now', ?)`,
      tenantId,
      `-${days} days`,
    );
  }

  listToolStats(tenantId: string, days: number) {
    return this.queryAll<{ status: string; n: number }>(
      `SELECT status, COUNT(*) AS n
      FROM tool_executions WHERE tenant_id = ? AND created_at >= datetime('now', ?)
      GROUP BY status`,
      tenantId,
      `-${days} days`,
    );
  }

  daily(tenantId: string, days: number) {
    return this.queryAll(
      `SELECT date(created_at) AS day, COUNT(*) AS requests,
      ROUND(AVG(total_latency_ms)) AS avg_latency_ms,
      SUM(token_prompt + token_completion) AS tokens
      FROM traces WHERE tenant_id = ? AND created_at >= datetime('now', ?)
      GROUP BY date(created_at) ORDER BY day`,
      tenantId,
      `-${days} days`,
    );
  }

  latestLatency(conversationId: string): number {
    return Number(
      this.queryOne<{ n: number }>(
        `SELECT total_latency_ms AS n FROM traces
      WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1`,
        conversationId,
      )?.n ?? 0,
    );
  }
}

export const traceRepository = new TraceRepository();
