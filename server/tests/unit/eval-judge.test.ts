import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../../src/config/index.js';
import { db, initDb } from '../../src/db/client.js';
import { EvalService } from '../../src/core/eval/EvalService.js';

const service = new EvalService();
const originalApiKey = config.openaiApiKey;

beforeAll(() => initDb());
afterEach(() => {
  config.openaiApiKey = originalApiKey;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.close());

describe('EvalService Judge', () => {
  it('uses the heuristic judge in mock mode', async () => {
    config.openaiApiKey = '';

    const scores = await service.judge(
      '退款多久到账？',
      '1-3 个工作日原路退回',
      '您好，退款将在 1-3 个工作日原路退回。',
      [],
      ['售后FAQ'],
    );

    expect(scores.judgeMode).toBe('heuristic');
    expect(scores.overall).toBeGreaterThan(0);
    expect(scores.overall).toBeLessThanOrEqual(1);
    expect(scores.reason).toContain('启发式');
  });

  it('falls back to the heuristic judge when the LLM API fails', async () => {
    config.openaiApiKey = 'test-key';
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));

    const scores = await service.judge('问题', '参考答案', '回答', [], []);

    expect(scores.judgeMode).toBe('heuristic');
    expect(scores.reason).toContain('启发式');
  });

  it('falls back when the LLM returns malformed JSON', async () => {
    config.openaiApiKey = 'test-key';
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'not-json' } }] }),
      }),
    );

    const scores = await service.judge('问题', '参考答案', '回答', [], []);

    expect(scores.judgeMode).toBe('heuristic');
  });

  it('clamps LLM scores and calculates the weighted overall score', async () => {
    config.openaiApiKey = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reason: 'good',
                  correctness: 1.2,
                  relevance: 0.8,
                  hallucination: -1,
                  tone: 0.5,
                }),
              },
            },
          ],
        }),
      }),
    );

    const scores = await service.judge('问题', '参考答案', '回答', [], []);

    expect(scores.judgeMode).toBe('llm');
    expect(scores.correctness).toBe(1);
    expect(scores.hallucination).toBe(0);
    expect(scores.overall).toBeCloseTo(0.4 * 1 + 0.3 * 0.8 + 0.2 * 0 + 0.1 * 0.5, 10);
  });

  it('compares two persisted runs and their per-case score deltas', () => {
    const insertRun = db.prepare(`INSERT INTO eval_runs
      (id, tenant_id, dataset_id, agent_id, status, total_cases, metrics)
      VALUES (?, 'demo', 'ds_support_v1', 'ag_support_demo', 'success', 1, ?)`);
    insertRun.run('eval_run_a', JSON.stringify({ passRate: 0.5 }));
    insertRun.run('eval_run_b', JSON.stringify({ passRate: 0.75 }));
    const insertResult = db.prepare(`INSERT INTO eval_results
      (id, run_id, case_id, tenant_id, overall_score) VALUES (?, ?, 'ec_001', 'demo', ?)`);
    insertResult.run('eval_result_a', 'eval_run_a', 0.5);
    insertResult.run('eval_result_b', 'eval_run_b', 0.8);

    const comparison = service.compare('demo', 'eval_run_a', 'eval_run_b');

    expect(comparison.deltas.passRate).toBe(0.25);
    expect(comparison.cases).toEqual([
      { caseId: 'ec_001', inputText: expect.any(String), scoreA: 0.5, scoreB: 0.8, delta: 0.3 },
    ]);
  });
});
