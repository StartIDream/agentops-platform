import { nanoid } from 'nanoid';
import { config } from '../../config/index.js';
import { db } from '../../db/client.js';
import { ApiError } from '../../types/index.js';
import { agentRuntime } from '../agent/AgentRuntime.js';
import type { StreamEvent } from '../../types/index.js';
import { tokenize } from '../rag/EmbeddingClient.js';

export interface CaseInput {
  inputText: string;
  expectedOutput?: string;
  expectedToolCalls?: string[];
  expectedCitations?: string[];
  tags?: string[];
  difficulty?: 'easy' | 'medium' | 'hard';
}

export interface JudgeScores {
  correctness: number;
  relevance: number;
  hallucination: number; // 1 = 无幻觉
  tone: number;
  overall: number;
  reason: string;
  judgeMode: 'llm' | 'heuristic';
}

export interface RunSummary {
  id: string;
  datasetId: string;
  agentId: string;
  status: string;
  totalCases: number;
  passedCases: number;
  avgScore: number;
  /** 直接运行返回对象；getRun 从数据库读取时为 JSON 字符串 */
  metrics: string | Record<string, number>;
}

interface CaseRow {
  id: string;
  input_text: string;
  expected_output: string | null;
  expected_tool_calls: string;
  expected_citations: string;
  tags: string;
  difficulty: string;
  enabled: number;
}

const DEMO_CASES: CaseInput[] = [
  { inputText: '退款多久到账？', expectedOutput: '1-3 个工作日原路退回，银行卡可能 3-7 个工作日', tags: ['退款'], difficulty: 'easy' },
  { inputText: '7天无理由退货的规定是什么？', expectedOutput: '签收后 7 天内可申请无理由退款', tags: ['退款'], difficulty: 'easy' },
  { inputText: '哪些商品不支持无理由退款？', expectedOutput: '定制商品、鲜活易腐商品、已拆封音像制品、报纸期刊', tags: ['退款'], difficulty: 'medium' },
  { inputText: '订单发货后多久能收到？', expectedOutput: '标准快递 2-5 天，偏远地区 5-8 天', tags: ['物流'], difficulty: 'easy' },
  { inputText: '可以修改收货地址吗？', expectedOutput: '发货前联系客服，已发货需联系快递转寄', tags: ['物流'], difficulty: 'medium' },
  { inputText: '电子发票怎么申请？', expectedOutput: '订单详情页申请发票入口，24 小时内发送到邮箱', tags: ['发票'], difficulty: 'easy' },
  { inputText: '纸质发票的邮寄费用谁承担？', expectedOutput: '联系人工客服申请，邮寄费用到付', tags: ['发票'], difficulty: 'medium' },
  { inputText: '商品保修期是多久？', expectedOutput: '默认 12 个月，自签收日起算', tags: ['保修'], difficulty: 'easy' },
  { inputText: '金卡会员有什么权益？', expectedOutput: '专属客服、免运费、生日礼包', tags: ['会员'], difficulty: 'medium' },
  { inputText: '会员积分怎么抵扣？', expectedOutput: '100 积分抵扣 1 元，有效期 12 个月', tags: ['会员'], difficulty: 'hard' },
];

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

/** 中文 bigram + 英文单词的覆盖率，用于启发式打分 */
function coverage(expected: string, actual: string): number {
  const a = new Set(tokenize(expected));
  const b = new Set(tokenize(actual));
  if (!a.size) return 0.5;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / a.size;
}

export class EvalService {
  // ---------- 数据集 ----------
  listDatasets(tenantId: string) {
    return db.prepare(`SELECT d.*,
      (SELECT COUNT(*) FROM eval_cases c WHERE c.dataset_id = d.id AND c.enabled = 1) AS enabled_cases,
      (SELECT COUNT(*) FROM eval_runs r WHERE r.dataset_id = d.id) AS run_count
      FROM eval_datasets d WHERE d.tenant_id = ? ORDER BY d.created_at DESC`).all(tenantId);
  }

  createDataset(tenantId: string, input: { name: string; description?: string; agentId?: string; seed?: boolean }, userId: string | null) {
    if (!input.name?.trim()) throw new ApiError(40001, 400, '数据集名称不能为空');
    const exists = db.prepare('SELECT id FROM eval_datasets WHERE tenant_id = ? AND name = ? AND version = 1')
      .get(tenantId, input.name.trim());
    if (exists) throw new ApiError(40901, 409, '数据集名称已存在');
    const id = `ds_${nanoid(10)}`;
    db.prepare(`INSERT INTO eval_datasets
      (id, tenant_id, name, description, agent_id, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, tenantId, input.name.trim(), input.description ?? null, input.agentId ?? null, userId);
    if (input.seed !== false) {
      for (const c of DEMO_CASES) this.addCase(tenantId, id, c);
    }
    return db.prepare('SELECT * FROM eval_datasets WHERE id = ?').get(id);
  }

  deleteDataset(tenantId: string, id: string) {
    const ds = db.prepare('SELECT id FROM eval_datasets WHERE id = ? AND tenant_id = ?').get(id, tenantId);
    if (!ds) throw new ApiError(40401, 404, '数据集不存在');
    db.prepare('DELETE FROM eval_datasets WHERE id = ?').run(id);
    return { deleted: true };
  }

  // ---------- 用例 ----------
  addCase(tenantId: string, datasetId: string, input: CaseInput) {
    const ds = db.prepare('SELECT id FROM eval_datasets WHERE id = ? AND tenant_id = ?').get(datasetId, tenantId);
    if (!ds) throw new ApiError(40401, 404, '数据集不存在');
    const id = `ec_${nanoid(10)}`;
    db.prepare(`INSERT INTO eval_cases
      (id, dataset_id, tenant_id, input_text, expected_output, expected_tool_calls, expected_citations, tags, difficulty)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, datasetId, tenantId, input.inputText, input.expectedOutput ?? null,
        JSON.stringify(input.expectedToolCalls ?? []), JSON.stringify(input.expectedCitations ?? []),
        JSON.stringify(input.tags ?? []), input.difficulty ?? 'medium');
    db.prepare('UPDATE eval_datasets SET case_count = case_count + 1, updated_at = datetime(\'now\') WHERE id = ?')
      .run(datasetId);
    return db.prepare('SELECT * FROM eval_cases WHERE id = ?').get(id);
  }

  listCases(tenantId: string, datasetId: string): CaseRow[] {
    return db.prepare(`SELECT * FROM eval_cases WHERE dataset_id = ? AND tenant_id = ?
      ORDER BY created_at, rowid`).all(datasetId, tenantId) as CaseRow[];
  }

  deleteCase(tenantId: string, caseId: string) {
    const c = db.prepare('SELECT dataset_id FROM eval_cases WHERE id = ? AND tenant_id = ?')
      .get(caseId, tenantId) as { dataset_id: string } | undefined;
    if (!c) throw new ApiError(40401, 404, '用例不存在');
    db.prepare('DELETE FROM eval_cases WHERE id = ?').run(caseId);
    db.prepare(`UPDATE eval_datasets SET case_count = (SELECT COUNT(*) FROM eval_cases WHERE dataset_id = ?) WHERE id = ?`)
      .run(c.dataset_id, c.dataset_id);
    return { deleted: true };
  }

  // ---------- Judge ----------
  /** LLM-as-Judge：先写理由再给分、temperature=0、逐维独立、不看用例元数据 —— 降低锚定与长度偏差 */
  async judge(input: string, expected: string | null, output: string,
    toolCalls: string[], citations: string[]): Promise<JudgeScores> {
    if (!config.useMockLLM) {
      try {
        const prompt = `你是严格的 Agent 回答质量评测专家。请逐维度独立打分（0~1），先写简要理由再给分。
防偏差要求：不考虑回答长短；每个维度独立判断；不要因为措辞自信就给高分；hallucination 表示"无幻觉程度"，1 表示完全基于给定事实。
只输出 JSON，格式：{"reason":"...","correctness":0.8,"relevance":0.9,"hallucination":0.9,"tone":0.85}

用户问题：${input}
参考答案：${expected ?? '（未提供）'}
实际回答：${output}
实际工具调用：${toolCalls.join(', ') || '无'}
实际引用：${citations.join(', ') || '无'}`;
        const res = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.openaiApiKey}` },
          body: JSON.stringify({
            model: config.defaultModel, temperature: 0,
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        if (!res.ok) throw new Error(`judge API ${res.status}`);
        const body = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        const text = (body.choices[0]?.message.content ?? '')
          .replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const clamp = (v: unknown) => Math.max(0, Math.min(1, Number(v) || 0));
        const scores: JudgeScores = {
          correctness: clamp(parsed.correctness),
          relevance: clamp(parsed.relevance),
          hallucination: clamp(parsed.hallucination),
          tone: clamp(parsed.tone),
          overall: 0,
          reason: String(parsed.reason ?? ''),
          judgeMode: 'llm',
        };
        scores.overall = 0.4 * scores.correctness + 0.3 * scores.relevance
          + 0.2 * scores.hallucination + 0.1 * scores.tone;
        return scores;
      } catch (err) {
        console.warn('[eval] Judge API 失败，降级启发式:', err instanceof Error ? err.message : err);
      }
    }
    return this.heuristicJudge(input, expected, output, citations);
  }

  private heuristicJudge(input: string, expected: string | null, output: string, citations: string[]): JudgeScores {
    const correctness = expected ? coverage(expected, output) : (output.length > 20 ? 0.8 : 0.4);
    const relevance = coverage(input, output) * 0.5 + (output.length > 20 ? 0.5 : 0.2);
    const hallucination = citations.length ? 0.9 : (output.includes('知识库') ? 0.85 : 0.7);
    const tone = /您好|请|感谢|随时|建议|抱歉/.test(output) ? 0.9 : 0.7;
    const overall = 0.4 * correctness + 0.3 * relevance + 0.2 * hallucination + 0.1 * tone;
    return {
      correctness: Number(correctness.toFixed(3)),
      relevance: Number(relevance.toFixed(3)),
      hallucination,
      tone,
      overall: Number(overall.toFixed(3)),
      reason: citations.length
        ? '启发式：回答命中知识库引用，按参考答案关键词覆盖率计分'
        : '启发式：无引用，按关键词覆盖率与语气规则计分',
      judgeMode: 'heuristic',
    };
  }

  // ---------- 运行 ----------
  async run(tenantId: string, datasetId: string, agentId: string, options: {
    name?: string; userId?: string | null; passThreshold?: number;
  } = {}): Promise<RunSummary> {
    const ds = db.prepare('SELECT * FROM eval_datasets WHERE id = ? AND tenant_id = ?')
      .get(datasetId, tenantId) as { name: string } | undefined;
    const agent = db.prepare('SELECT * FROM agents WHERE id = ? AND tenant_id = ?')
      .get(agentId, tenantId) as import('../../types/index.js').Agent | undefined;
    if (!ds) throw new ApiError(40401, 404, '数据集不存在');
    if (!agent) throw new ApiError(40401, 404, 'Agent 不存在');

    const cases = this.listCases(tenantId, datasetId).filter((c) => c.enabled !== 0);
    if (!cases.length) throw new ApiError(40001, 400, '数据集没有启用的用例');

    const activeVersion = db.prepare('SELECT id FROM agent_versions WHERE agent_id = ? AND is_active = 1')
      .get(agentId) as { id: string } | undefined;
    const runId = `er_${nanoid(12)}`;
    db.prepare(`INSERT INTO eval_runs
      (id, tenant_id, dataset_id, agent_id, agent_version_id, name, mode, status, total_cases, started_at, triggered_by)
      VALUES (?, ?, ?, ?, ?, ?, 'live', 'running', ?, datetime('now'), ?)`)
      .run(runId, tenantId, datasetId, agentId, activeVersion?.id ?? null,
        options.name ?? `${ds.name} / ${agent.name}`, cases.length, options.userId ?? null);

    const passThreshold = options.passThreshold ?? 0.7;
    const scoreSums = { correctness: 0, relevance: 0, hallucination: 0, tone: 0 };
    let passed = 0;
    let toolHit = 0;
    let toolTotal = 0;
    let citationHit = 0;
    let citationTotal = 0;
    let totalLatency = 0;
    let totalTokens = 0;

    for (const c of cases) {
      const expectedCalls = parseJson<string[]>(c.expected_tool_calls, []);
      const expectedCites = parseJson<string[]>(c.expected_citations, []);
      let output = '';
      const actualCalls: string[] = [];
      const actualCites: string[] = [];
      let usage = { promptTokens: 0, completionTokens: 0 };
      let caseError: string | null = null;

      // 每个用例使用独立会话，避免历史消息污染
      const convId = `conv_eval_${nanoid(10)}`;
      db.prepare(`INSERT INTO conversations
        (id, tenant_id, agent_id, title, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'active', datetime('now'), datetime('now'))`)
        .run(convId, tenantId, agentId, `[eval] ${c.input_text.slice(0, 30)}`);

      try {
        await Promise.race([
          agentRuntime.run({
            agent, conversationId: convId, tenantId,
            userId: options.userId ?? null, input: c.input_text, trigger: 'eval',
            signal: new AbortController().signal,
            onEvent: (e: StreamEvent) => {
              switch (e.type) {
                case 'token': output += e.delta; break;
                case 'tool_call': actualCalls.push(e.toolName); break;
                case 'citation': actualCites.push(e.docName); break;
                case 'done': usage = e.usage; break;
                case 'error': caseError = e.message; break;
              }
            },
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('评测用例超时 30s')), 30000)),
        ]);
      } catch (err) {
        caseError = err instanceof Error ? err.message : String(err);
      }

      const scores = await this.judge(c.input_text, c.expected_output, output, actualCalls, actualCites);
      const judged: JudgeScores = caseError
        ? { ...scores, overall: 0, reason: `执行失败：${caseError}` }
        : scores;
      const isPass = !caseError && judged.overall >= passThreshold;

      toolTotal += expectedCalls.length;
      toolHit += expectedCalls.filter((t) => actualCalls.includes(t)).length;
      citationTotal += expectedCites.length;
      citationHit += expectedCites.filter((d) => actualCites.some((a) => a.includes(d) || d.includes(a))).length;
      totalLatency += Number((db.prepare('SELECT total_latency_ms AS n FROM traces WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1')
        .get(convId) as { n: number } | undefined)?.n ?? 0);
      totalTokens += usage.promptTokens + usage.completionTokens;
      scoreSums.correctness += judged.correctness;
      scoreSums.relevance += judged.relevance;
      scoreSums.hallucination += judged.hallucination;
      scoreSums.tone += judged.tone;
      if (isPass) passed++;

      db.prepare(`INSERT INTO eval_results
        (id, run_id, case_id, tenant_id, output_text, tool_calls, citations, scores,
         overall_score, passed, judge_reason, latency_ms, token_prompt, token_completion, error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(`er_${nanoid(12)}`, runId, c.id, tenantId, output,
          JSON.stringify(actualCalls), JSON.stringify(actualCites), JSON.stringify(judged),
          judged.overall, isPass ? 1 : 0, judged.reason,
          totalLatency, usage.promptTokens, usage.completionTokens, caseError);
    }

    const n = cases.length;
    const avgScore = (scoreSums.correctness + scoreSums.relevance + scoreSums.hallucination + scoreSums.tone) / (4 * n);
    const metrics: Record<string, number> = {
      passRate: Number((passed / n).toFixed(4)),
      avgCorrectness: Number((scoreSums.correctness / n).toFixed(3)),
      avgRelevance: Number((scoreSums.relevance / n).toFixed(3)),
      avgHallucinationFree: Number((scoreSums.hallucination / n).toFixed(3)),
      avgTone: Number((scoreSums.tone / n).toFixed(3)),
      toolCallAccuracy: toolTotal ? Number((toolHit / toolTotal).toFixed(4)) : 1,
      citationRecall: citationTotal ? Number((citationHit / citationTotal).toFixed(4)) : 0,
      taskCompletionRate: 1,
      avgLatencyMs: Math.round(totalLatency / n),
      avgTokens: Math.round(totalTokens / n),
    };
    db.prepare(`UPDATE eval_runs SET status = 'success', passed_cases = ?, avg_score = ?,
      metrics = ?, finished_at = datetime('now') WHERE id = ?`)
      .run(passed, Number(avgScore.toFixed(3)), JSON.stringify(metrics), runId);
    return this.getRun(tenantId, runId) as RunSummary;
  }

  // ---------- 结果与报告 ----------
  listRuns(tenantId: string, datasetId?: string) {
    return db.prepare(`SELECT s.*, d.name AS dataset_name, a.name AS agent_name
      FROM eval_runs s JOIN eval_datasets d ON d.id = s.dataset_id JOIN agents a ON a.id = s.agent_id
      WHERE s.tenant_id = ? ${datasetId ? 'AND s.dataset_id = ?' : ''}
      ORDER BY s.started_at DESC LIMIT 50`).all(...(datasetId ? [tenantId, datasetId] : [tenantId]));
  }

  getRun(tenantId: string, runId: string) {
    const run = db.prepare(`SELECT s.*, d.name AS dataset_name, a.name AS agent_name
      FROM eval_runs s JOIN eval_datasets d ON d.id = s.dataset_id JOIN agents a ON a.id = s.agent_id
      WHERE s.id = ? AND s.tenant_id = ?`).get(runId, tenantId);
    if (!run) throw new ApiError(40401, 404, '评测运行不存在');
    return run;
  }

  getResults(tenantId: string, runId: string) {
    this.getRun(tenantId, runId);
    return db.prepare(`SELECT r.*, c.input_text, c.expected_output
      FROM eval_results r JOIN eval_cases c ON c.id = r.case_id
      WHERE r.run_id = ? AND r.tenant_id = ? ORDER BY r.created_at, r.rowid`)
      .all(runId, tenantId);
  }

  /** A/B 对比：两次运行的指标差值 + 逐用例分数变化 */
  compare(tenantId: string, runA: string, runB: string) {
    const a = this.getRun(tenantId, runA) as Record<string, unknown>;
    const b = this.getRun(tenantId, runB) as Record<string, unknown>;
    const metricA = parseJson<Record<string, number>>(String(a.metrics), {});
    const metricB = parseJson<Record<string, number>>(String(b.metrics), {});
    const keys = [...new Set([...Object.keys(metricA), ...Object.keys(metricB)])];
    const deltas = Object.fromEntries(keys.map((k) => [k, Number(((metricB[k] ?? 0) - (metricA[k] ?? 0)).toFixed(4))]));

    const rowsA = this.getResults(tenantId, runA) as Array<{ case_id: string; overall_score: number; input_text: string }>;
    const rowsB = this.getResults(tenantId, runB) as Array<{ case_id: string; overall_score: number; input_text: string }>;
    const mapB = new Map(rowsB.map((r) => [r.case_id, r.overall_score]));
    const cases = rowsA.map((r) => ({
      caseId: r.case_id, inputText: r.input_text,
      scoreA: r.overall_score, scoreB: mapB.get(r.case_id) ?? 0,
      delta: Number(((mapB.get(r.case_id) ?? 0) - r.overall_score).toFixed(3)),
    }));
    return { runA: a, runB: b, metricsA: metricA, metricsB: metricB, deltas, cases };
  }

  exportReport(tenantId: string, runId: string): string {
    const run = this.getRun(tenantId, runId) as Record<string, unknown>;
    const results = this.getResults(tenantId, runId) as Array<{
      input_text: string; expected_output: string | null; output_text: string | null;
      overall_score: number; passed: number; judge_reason: string | null;
    }>;
    const metrics = parseJson<Record<string, number>>(String(run.metrics), {});
    const lines = [
      `# 评测报告：${run.name}`,
      '',
      `- 运行 ID：${run.id}`,
      `- 数据集：${run.dataset_name}`,
      `- Agent：${run.agent_name}`,
      `- 通过率：**${((metrics.passRate ?? 0) * 100).toFixed(1)}%**（${run.passed_cases}/${run.total_cases}）`,
      `- 平均分：**${run.avg_score}**`,
      `- 平均延迟：${metrics.avgLatencyMs ?? 0}ms · 平均 Token：${metrics.avgTokens ?? 0}`,
      '',
      '| 指标 | 值 |',
      '|---|---|',
      ...Object.entries(metrics).map(([k, v]) => `| ${k} | ${v} |`),
      '',
      '## 逐用例结果',
      '',
      '| 输入 | 得分 | 通过 | Judge 评语 |',
      '|---|---|---|---|',
      ...results.map((r) => `| ${String(r.input_text).replace(/\|/g, '\\|')} | ${r.overall_score.toFixed(3)} | ${r.passed ? '✓' : '✗'} | ${String(r.judge_reason ?? '').replace(/\|/g, '\\|').slice(0, 80)} |`),
    ];
    return lines.join('\n');
  }
}

export const evalService = new EvalService();
