import { BaseRepository, type RepositoryRow } from './BaseRepository.js';

export interface CaseInputLike {
  inputText: string;
  expectedOutput?: string | null;
  expectedToolCalls?: string[];
  expectedCitations?: string[];
  tags?: string[];
  difficulty?: string;
}

/** eval_datasets / eval_cases / eval_runs / eval_results 的数据访问边界。 */
class EvalRepository extends BaseRepository {
  listDatasets(tenantId: string) {
    return this.queryAll(
      `SELECT d.*,
      (SELECT COUNT(*) FROM eval_cases c WHERE c.dataset_id = d.id AND c.enabled = 1) AS enabled_cases,
      (SELECT COUNT(*) FROM eval_runs r WHERE r.dataset_id = d.id) AS run_count
      FROM eval_datasets d WHERE d.tenant_id = ? ORDER BY d.created_at DESC`,
      tenantId,
    );
  }

  findDatasetByName(tenantId: string, name: string) {
    return this.queryOne(
      'SELECT id FROM eval_datasets WHERE tenant_id = ? AND name = ? AND version = 1',
      tenantId,
      name,
    );
  }

  createDataset(input: {
    id: string;
    tenantId: string;
    name: string;
    description?: string | null;
    agentId?: string | null;
    userId?: string | null;
  }): void {
    this.execute(
      `INSERT INTO eval_datasets (id, tenant_id, name, description, agent_id, created_by)
      VALUES (?, ?, ?, ?, ?, ?)`,
      input.id,
      input.tenantId,
      input.name,
      input.description ?? null,
      input.agentId ?? null,
      input.userId ?? null,
    );
  }

  getDataset(id: string) {
    return this.queryOne('SELECT * FROM eval_datasets WHERE id = ?', id);
  }

  getDatasetForTenant(id: string, tenantId: string) {
    return this.queryOne(
      'SELECT * FROM eval_datasets WHERE id = ? AND tenant_id = ?',
      id,
      tenantId,
    );
  }

  deleteDataset(id: string): number {
    return this.execute('DELETE FROM eval_datasets WHERE id = ?', id).changes;
  }

  addCase(input: {
    id: string;
    datasetId: string;
    tenantId: string;
    caseInput: CaseInputLike;
  }): void {
    this.execute(
      `INSERT INTO eval_cases
      (id, dataset_id, tenant_id, input_text, expected_output, expected_tool_calls,
       expected_citations, tags, difficulty)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.datasetId,
      input.tenantId,
      input.caseInput.inputText,
      input.caseInput.expectedOutput ?? null,
      JSON.stringify(input.caseInput.expectedToolCalls ?? []),
      JSON.stringify(input.caseInput.expectedCitations ?? []),
      JSON.stringify(input.caseInput.tags ?? []),
      input.caseInput.difficulty ?? 'medium',
    );
    this.execute(
      "UPDATE eval_datasets SET case_count = case_count + 1, updated_at = datetime('now') WHERE id = ?",
      input.datasetId,
    );
  }

  getCase(id: string) {
    return this.queryOne('SELECT * FROM eval_cases WHERE id = ?', id);
  }

  listCases<T = RepositoryRow>(tenantId: string, datasetId: string): T[] {
    return this.queryAll<T>(
      `SELECT * FROM eval_cases WHERE dataset_id = ? AND tenant_id = ?
      ORDER BY created_at, rowid`,
      datasetId,
      tenantId,
    );
  }

  getCaseDataset(caseId: string, tenantId: string) {
    return this.queryOne<{ dataset_id: string }>(
      'SELECT dataset_id FROM eval_cases WHERE id = ? AND tenant_id = ?',
      caseId,
      tenantId,
    );
  }

  deleteCase(caseId: string): void {
    this.execute('DELETE FROM eval_cases WHERE id = ?', caseId);
  }

  recountCases(datasetId: string): void {
    this.execute(
      `UPDATE eval_datasets SET case_count =
      (SELECT COUNT(*) FROM eval_cases WHERE dataset_id = ?) WHERE id = ?`,
      datasetId,
      datasetId,
    );
  }

  createRun(input: {
    id: string;
    tenantId: string;
    datasetId: string;
    agentId: string;
    agentVersionId?: string | null;
    name: string;
    totalCases: number;
    userId?: string | null;
  }): void {
    this.execute(
      `INSERT INTO eval_runs
      (id, tenant_id, dataset_id, agent_id, agent_version_id, name, mode, status,
       total_cases, started_at, triggered_by)
      VALUES (?, ?, ?, ?, ?, ?, 'live', 'running', ?, datetime('now'), ?)`,
      input.id,
      input.tenantId,
      input.datasetId,
      input.agentId,
      input.agentVersionId ?? null,
      input.name,
      input.totalCases,
      input.userId ?? null,
    );
  }

  insertResult(input: {
    id: string;
    runId: string;
    caseId: string;
    tenantId: string;
    outputText: string;
    toolCalls: string[];
    citations: string[];
    scores: unknown;
    overallScore: number;
    passed: boolean;
    judgeReason: string;
    latencyMs: number;
    promptTokens: number;
    completionTokens: number;
    error: string | null;
  }): void {
    this.execute(
      `INSERT INTO eval_results
      (id, run_id, case_id, tenant_id, output_text, tool_calls, citations, scores,
       overall_score, passed, judge_reason, latency_ms, token_prompt, token_completion, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.runId,
      input.caseId,
      input.tenantId,
      input.outputText,
      JSON.stringify(input.toolCalls),
      JSON.stringify(input.citations),
      JSON.stringify(input.scores),
      input.overallScore,
      input.passed ? 1 : 0,
      input.judgeReason,
      input.latencyMs,
      input.promptTokens,
      input.completionTokens,
      input.error,
    );
  }

  finishRun(runId: string, passedCases: number, avgScore: number, metrics: unknown): void {
    this.execute(
      `UPDATE eval_runs SET status = 'success', passed_cases = ?, avg_score = ?,
      metrics = ?, finished_at = datetime('now') WHERE id = ?`,
      passedCases,
      avgScore,
      JSON.stringify(metrics),
      runId,
    );
  }

  listRuns(tenantId: string, datasetId?: string) {
    return this.queryAll(
      `SELECT s.*, d.name AS dataset_name, a.name AS agent_name
      FROM eval_runs s JOIN eval_datasets d ON d.id = s.dataset_id JOIN agents a ON a.id = s.agent_id
      WHERE s.tenant_id = ? ${datasetId ? 'AND s.dataset_id = ?' : ''}
      ORDER BY s.started_at DESC LIMIT 50`,
      ...(datasetId ? [tenantId, datasetId] : [tenantId]),
    );
  }

  getRun<T = RepositoryRow>(tenantId: string, runId: string): T | undefined {
    return this.queryOne<T>(
      `SELECT s.*, d.name AS dataset_name, a.name AS agent_name
      FROM eval_runs s JOIN eval_datasets d ON d.id = s.dataset_id JOIN agents a ON a.id = s.agent_id
      WHERE s.id = ? AND s.tenant_id = ?`,
      runId,
      tenantId,
    );
  }

  getResults(tenantId: string, runId: string) {
    return this.queryAll(
      `SELECT r.*, c.input_text, c.expected_output
      FROM eval_results r JOIN eval_cases c ON c.id = r.case_id
      WHERE r.run_id = ? AND r.tenant_id = ? ORDER BY r.created_at, r.rowid`,
      runId,
      tenantId,
    );
  }
}

export const evalRepository = new EvalRepository();
