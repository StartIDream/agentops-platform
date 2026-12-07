import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDb } from '../../src/db/client.js';
import { TraceService } from '../../src/core/trace/TraceService.js';

const service = new TraceService();

beforeAll(() => initDb());
afterAll(() => db.close());

describe('TraceService', () => {
  it('calculates nearest-rank P50/P95/P99 percentiles from public metrics', () => {
    const insert = db.prepare(`INSERT INTO traces
      (id, tenant_id, status, total_latency_ms, token_prompt, token_completion, model_name, created_at)
      VALUES (?, 'demo', 'success', ?, 10, 5, 'gpt-4o-mini', datetime('now'))`);
    for (let latency = 1; latency <= 20; latency++) {
      insert.run(`trace_latency_${latency}`, latency);
    }
    db.prepare(
      `INSERT INTO tool_executions (id, tenant_id, tool_name, status)
      VALUES ('tool_metric_1', 'demo', 'query_order', 'success'),
             ('tool_metric_2', 'demo', 'apply_refund', 'failed')`,
    ).run();

    const metrics = service.metrics('demo');

    expect(metrics.requestCount).toBe(20);
    expect(metrics.latency).toEqual({ avg: 11, p50: 10, p95: 19, p99: 20 });
    expect(metrics.successRate).toBe(1);
    expect(metrics.tokens).toEqual({ prompt: 200, completion: 100 });
    expect(metrics.tools).toEqual({
      total: 2,
      successRate: 0.5,
      byStatus: { success: 1, failed: 1 },
    });
  });

  it('returns zeroed percentiles when a tenant has no traces', () => {
    const metrics = service.metrics('empty-tenant');

    expect(metrics.requestCount).toBe(0);
    expect(metrics.latency).toEqual({ avg: 0, p50: 0, p95: 0, p99: 0 });
    expect(metrics.tools.successRate).toBe(0);
  });

  it('builds a span tree and a chronological replay stream', () => {
    db.prepare(
      `INSERT INTO traces (id, tenant_id, input_text, output_text, total_latency_ms, status)
      VALUES ('trace_tree', 'demo', 'question', 'answer', 30, 'success')`,
    ).run();
    db.prepare(
      `INSERT INTO spans
      (id, trace_id, parent_span_id, name, kind, start_offset_ms, duration_ms, input, output)
      VALUES ('span_root', 'trace_tree', NULL, 'agent.run', 'agent', 0, 30, '{}', '{}'),
             ('span_child', 'trace_tree', 'span_root', 'llm.call', 'llm', 5, 20, '{"x":1}', '{"y":2}')`,
    ).run();

    const detail = service.getDetail('demo', 'trace_tree');
    const replay = service.replay('demo', 'trace_tree');

    expect(detail.spans).toHaveLength(1);
    expect(detail.spans[0].children[0].name).toBe('llm.call');
    expect(detail.stats).toMatchObject({
      spanCount: 2,
      byKind: { agent: 1, llm: 1 },
      criticalPathMs: 30,
      selfTimeMs: 50,
    });
    expect(replay.map((step) => step.type)).toEqual(['input', 'span', 'span', 'output']);
    expect(replay[3].payload).toBe('answer');
  });
});
