/**
 * 阶段 D · Node 业务视图指标（Prometheus 文本格式， exposition v0.0.4）。
 *
 * 数据来源：自研 TraceService 的 SQLite 真实数据（traces / spans / tool_executions），
 * 与 OTel Collector 的 spanmetrics RED 指标互补——RED 由标准采集层生成，
 * 业务指标（Token 成本 / 护栏拦截 / 工具成功率）由业务视图直接暴露。
 */
import { db } from '../db/client.js';

interface CountRow {
  name: string;
  status: string;
  n: number;
}

function esc(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function escapeLabel(v: string): string {
  return esc(String(v));
}

/**
 * 生成 Prometheus 文本。tenantId 过滤保证多租户隔离（不跨租户暴露数据）。
 */
export function renderMetrics(tenantId: string): string {
  const lines: string[] = [];
  const push = (
    name: string,
    help: string,
    type: string,
    rows: Array<{ labels: string; value: number | string }>,
  ) => {
    lines.push(`# HELP ${name} ${help}`);
    lines.push(`# TYPE ${name} ${type}`);
    for (const r of rows) lines.push(`${name}${r.labels ? `{${r.labels}}` : ''} ${r.value}`);
  };

  // 请求总数 / 成本 / Token（按状态与模型聚合）
  const byStatus = db
    .prepare(
      `SELECT status, COUNT(*) AS n, SUM(token_prompt) AS tp, SUM(token_completion) AS tc,
              ROUND(SUM(cost_cny), 6) AS cost
       FROM traces WHERE tenant_id = ? GROUP BY status`,
    )
    .all(tenantId) as Array<{ status: string; n: number; tp: number; tc: number; cost: number }>;
  push(
    'agentops_trace_requests_total',
    'Traces by status (business view from SQLite)',
    'counter',
    byStatus.map((r) => ({ labels: `status="${escapeLabel(r.status)}"`, value: r.n })),
  );
  push(
    'agentops_trace_cost_cny_total',
    'Estimated LLM cost in CNY by engine',
    'counter',
    byStatus.map((r) => ({ labels: `engine="node"`, value: r.cost ?? 0 })),
  );
  push(
    'agentops_trace_tokens_total',
    'Token usage by kind',
    'counter',
    byStatus.flatMap((r) => [
      { labels: `kind="prompt"`, value: r.tp ?? 0 },
      { labels: `kind="completion"`, value: r.tc ?? 0 },
    ]),
  );

  // 护栏拦截率：spans.kind='guardrail' 且 status='error' 视为拦截
  const guardrails = db
    .prepare(
      `SELECT s.name, s.status, COUNT(*) AS n
       FROM spans s JOIN traces t ON t.id = s.trace_id
       WHERE t.tenant_id = ? AND s.kind = 'guardrail'
       GROUP BY s.name, s.status`,
    )
    .all(tenantId) as CountRow[];
  push(
    'agentops_trace_guardrail_intercepts_total',
    'Guardrail span outcomes by stage/kind',
    'counter',
    guardrails.map((r) => ({
      labels: `stage="${escapeLabel(r.name.includes('output') ? 'output' : 'input')}",status="${escapeLabel(r.status)}"`,
      value: r.n,
    })),
  );

  // 工具成功率
  const tools = db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM tool_executions
       WHERE tenant_id = ? GROUP BY status`,
    )
    .all(tenantId) as Array<{ status: string; n: number }>;
  push(
    'agentops_trace_tool_calls_total',
    'Tool executions by status',
    'counter',
    tools.map((r) => ({ labels: `status="${escapeLabel(r.status)}"`, value: r.n })),
  );

  // 延迟直方图（简化：按状态给出计数与 sum，Grafana 用 increase 计算均值）
  const latency = db
    .prepare(
      `SELECT status, COUNT(*) AS n, SUM(total_latency_ms) AS ms
       FROM traces WHERE tenant_id = ? GROUP BY status`,
    )
    .all(tenantId) as Array<{ status: string; n: number; ms: number }>;
  push(
    'agentops_trace_latency_ms_sum',
    'Total latency milliseconds by status',
    'gauge',
    latency.map((r) => ({ labels: `status="${escapeLabel(r.status)}"`, value: r.ms ?? 0 })),
  );
  push(
    'agentops_trace_latency_count',
    'Trace count by status',
    'gauge',
    latency.map((r) => ({ labels: `status="${escapeLabel(r.status)}"`, value: r.n })),
  );

  return lines.join('\n') + '\n';
}
