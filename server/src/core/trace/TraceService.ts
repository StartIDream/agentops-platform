import { db } from '../../db/client.js';
import { ApiError } from '../../types/index.js';

export interface SpanNode {
  id: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  status: string;
  startOffsetMs: number;
  durationMs: number;
  input: unknown;
  output: unknown;
  tokenPrompt: number;
  tokenCompletion: number;
  error: string | null;
  children: SpanNode[];
}

export interface TraceDetail {
  trace: Record<string, unknown>;
  spans: SpanNode[];
  stats: {
    spanCount: number;
    byKind: Record<string, number>;
    criticalPathMs: number;
    selfTimeMs: number;
    tokenPrompt: number;
    tokenCompletion: number;
  };
}

export interface ReplayStep {
  step: number;
  atMs: number;
  type: 'input' | 'span' | 'output';
  kind?: string;
  name?: string;
  status?: string;
  durationMs?: number;
  payload: unknown;
}

interface SpanRow {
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
}

function parseJson(value: string | null | undefined, fallback: unknown = {}): unknown {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return sorted[Math.max(0, idx)];
}

export class TraceService {
  /** Trace 详情 + Span 树 + 关键路径统计 */
  getDetail(tenantId: string, traceId: string): TraceDetail {
    const trace = db.prepare('SELECT * FROM traces WHERE id = ? AND tenant_id = ?')
      .get(traceId, tenantId) as Record<string, unknown> | undefined;
    if (!trace) throw new ApiError(40401, 404, 'Trace 不存在');

    const rows = db.prepare('SELECT * FROM spans WHERE trace_id = ? ORDER BY start_offset_ms, rowid')
      .all(traceId) as SpanRow[];
    const nodes = new Map<string, SpanNode>();
    for (const r of rows) {
      nodes.set(r.id, {
        id: r.id,
        parentSpanId: r.parent_span_id,
        name: r.name,
        kind: r.kind,
        status: r.status,
        startOffsetMs: r.start_offset_ms,
        durationMs: r.duration_ms,
        input: parseJson(r.input),
        output: parseJson(r.output),
        tokenPrompt: r.token_prompt,
        tokenCompletion: r.token_completion,
        error: r.error,
        children: [],
      });
    }
    const roots: SpanNode[] = [];
    for (const node of nodes.values()) {
      const parent = node.parentSpanId ? nodes.get(node.parentSpanId) : undefined;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    const sortTree = (list: SpanNode[]) => {
      list.sort((a, b) => a.startOffsetMs - b.startOffsetMs);
      list.forEach((n) => sortTree(n.children));
    };
    sortTree(roots);

    const byKind: Record<string, number> = {};
    let tokenPrompt = 0;
    let tokenCompletion = 0;
    let selfTimeMs = 0;
    for (const r of rows) {
      byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
      tokenPrompt += r.token_prompt;
      tokenCompletion += r.token_completion;
      selfTimeMs += r.duration_ms;
    }
    const criticalPathMs = rows.length
      ? Math.max(...rows.map((r) => r.start_offset_ms + r.duration_ms)) : 0;

    return {
      trace,
      spans: roots,
      stats: { spanCount: rows.length, byKind, criticalPathMs, selfTimeMs, tokenPrompt, tokenCompletion },
    };
  }

  /** 逐步回放：把 Trace 的 Span 按时间线摊平成事件流 */
  replay(tenantId: string, traceId: string): ReplayStep[] {
    const detail = this.getDetail(tenantId, traceId);
    const flat: SpanNode[] = [];
    const walk = (nodes: SpanNode[]) => nodes.forEach((n) => { flat.push(n); walk(n.children); });
    walk(detail.spans);
    flat.sort((a, b) => a.startOffsetMs - b.startOffsetMs || b.durationMs - a.durationMs);

    const steps: ReplayStep[] = [{
      step: 1, atMs: 0, type: 'input', payload: detail.trace.input_text ?? '',
    }];
    flat.forEach((n, i) => {
      steps.push({
        step: i + 2,
        atMs: n.startOffsetMs,
        type: 'span',
        kind: n.kind,
        name: n.name,
        status: n.status,
        durationMs: n.durationMs,
        payload: { input: n.input, output: n.output, error: n.error },
      });
    });
    steps.push({
      step: steps.length + 1,
      atMs: Number(detail.trace.total_latency_ms ?? 0),
      type: 'output',
      payload: detail.trace.output_text ?? '',
    });
    return steps;
  }

  /** 聚合指标：P50/P95/P99、成本、工具成功率、按天趋势 */
  metrics(tenantId: string, days = 7) {
    const traces = db.prepare(`
      SELECT status, total_latency_ms, token_prompt, token_completion, cost_cny, model_name, created_at
      FROM traces WHERE tenant_id = ? AND created_at >= datetime('now', ?)
    `).all(tenantId, `-${days} days`) as Array<{
      status: string; total_latency_ms: number; token_prompt: number;
      token_completion: number; cost_cny: number; model_name: string | null; created_at: string;
    }>;

    const prices = new Map<string, { input: number; output: number }>();
    for (const m of db.prepare('SELECT model_name, cost_per_million_input, cost_per_million_output FROM model_configs')
      .all() as Array<{ model_name: string; cost_per_million_input: number; cost_per_million_output: number }>) {
      prices.set(m.model_name, { input: m.cost_per_million_input, output: m.cost_per_million_output });
    }

    let totalCost = 0;
    for (const t of traces) {
      const p = prices.get(t.model_name ?? '') ?? { input: 0.15, output: 0.6 };
      totalCost += (t.token_prompt / 1e6) * p.input + (t.token_completion / 1e6) * p.output;
    }

    const latencies = traces.map((t) => t.total_latency_ms).sort((a, b) => a - b);
    const success = traces.filter((t) => t.status === 'success').length;
    const toolStats = db.prepare(`
      SELECT status, COUNT(*) AS n FROM tool_executions
      WHERE tenant_id = ? AND created_at >= datetime('now', ?) GROUP BY status
    `).all(tenantId, `-${days} days`) as Array<{ status: string; n: number }>;
    const toolTotal = toolStats.reduce((s, r) => s + r.n, 0);
    const toolSuccess = toolStats.filter((r) => r.status === 'success' || r.status === 'cached')
      .reduce((s, r) => s + r.n, 0);

    const daily = db.prepare(`
      SELECT date(created_at) AS day, COUNT(*) AS requests,
        ROUND(AVG(total_latency_ms)) AS avg_latency_ms,
        SUM(token_prompt + token_completion) AS tokens
      FROM traces WHERE tenant_id = ? AND created_at >= datetime('now', ?)
      GROUP BY date(created_at) ORDER BY day
    `).all(tenantId, `-${days} days`);

    return {
      days,
      requestCount: traces.length,
      successRate: traces.length ? Number((success / traces.length).toFixed(4)) : 0,
      latency: {
        avg: latencies.length ? Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length) : 0,
        p50: percentile(latencies, 0.5),
        p95: percentile(latencies, 0.95),
        p99: percentile(latencies, 0.99),
      },
      tokens: {
        prompt: traces.reduce((s, t) => s + t.token_prompt, 0),
        completion: traces.reduce((s, t) => s + t.token_completion, 0),
      },
      costCny: Number(totalCost.toFixed(4)),
      tools: {
        total: toolTotal,
        successRate: toolTotal ? Number((toolSuccess / toolTotal).toFixed(4)) : 0,
        byStatus: Object.fromEntries(toolStats.map((r) => [r.status, r.n])),
      },
      daily,
    };
  }
}

export const traceService = new TraceService();
