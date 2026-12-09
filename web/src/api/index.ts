import type { ApiResult } from '../types';

const TOKEN_KEY = 'agentops_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}
export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`/api/v1${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const body = (await res.json()) as ApiResult<T>;
  if (body.code !== 0) throw new Error(body.message);
  return body.data;
}

/** 后端消息存储为 snake_case + JSON 字符串，前端统一映射为 ChatMessage */
type MessageRow = {
  id: string; role: 'user' | 'assistant' | 'tool'; content: string; thinking?: string | null;
  tool_calls?: string | null; tool_results?: string | null; citations?: string | null;
  token_prompt?: number; token_completion?: number; latency_ms?: number;
};
function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}
function mapMessage(row: MessageRow): import('../types').ChatMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content ?? '',
    thinking: row.thinking ?? undefined,
    toolCalls: parseJson(row.tool_calls, []),
    toolResults: parseJson(row.tool_results, []),
    citations: parseJson(row.citations, []),
    usage: row.token_prompt || row.token_completion
      ? { promptTokens: row.token_prompt ?? 0, completionTokens: row.token_completion ?? 0 }
      : undefined,
    latencyMs: row.latency_ms ?? undefined,
  };
}

export const api = {
  login: (username: string, password: string) =>
    request<{ accessToken: string; user: { id: string; username: string; role: string } }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  me: () => request<{ id: string; username: string; role: string }>('/auth/me'),
  listAgents: () => request<import('../types').Agent[]>('/agents'),
  createConversation: (agentId: string, title?: string) =>
    request<import('../types').Conversation>('/conversations', {
      method: 'POST',
      body: JSON.stringify({ agentId, title }),
    }),
  listConversations: () => request<{ list: import('../types').Conversation[]; total: number }>('/conversations'),
  listMessages: async (conversationId: string) => {
    const res = await request<{ list: MessageRow[] }>(`/conversations/${conversationId}/messages`);
    return { ...res, list: res.list.map(mapMessage) };
  },
  listTraces: (params?: { conversationId?: string; limit?: number; offset?: number }) => {
    const q = new URLSearchParams();
    if (params?.conversationId) q.set('conversationId', params.conversationId);
    if (params?.limit) q.set('limit', String(params.limit));
    if (params?.offset) q.set('offset', String(params.offset));
    const qs = q.toString();
    return request<{ list: import('../types').TraceRecord[]; total: number; hasMore: boolean }>(`/traces${qs ? `?${qs}` : ''}`);
  },
  getTrace: (id: string) => request<import('../types').TraceDetail>(`/traces/${id}`),
  getTraceReplay: (id: string) => request<import('../types').ReplayStep[]>(`/traces/${id}/replay`),
  getTraceMetrics: (days = 7) => request<import('../types').TraceMetrics>(`/traces/metrics?days=${days}`),

  // 工具系统
  listTools: () => request<import('../types').ToolRecord[]>('/tools'),
  createTool: (data: unknown) => request<{ id: string; name: string }>('/tools', { method: 'POST', body: JSON.stringify(data) }),
  updateTool: (id: string, data: unknown) => request<unknown>(`/tools/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteTool: (id: string) => request<{ deleted: boolean }>(`/tools/${id}`, { method: 'DELETE' }),
  testTool: (id: string, args: Record<string, unknown>) => request<import('../types').ToolExecResult>(`/tools/${id}/test`, { method: 'POST', body: JSON.stringify({ arguments: args }) }),
  listToolExecutions: () => request<{ list: import('../types').ToolExecRecord[] }>('/tools/executions/all'),

  // MCP
  listMcpServers: () => request<Array<{ id: string; name: string; url: string; status: string; tool_count: number }>>('/mcp/servers'),
  addMcpServer: (data: unknown) => request<{ id: string }>('/mcp/servers', { method: 'POST', body: JSON.stringify(data) }),
  refreshMcpServer: (id: string) => request<{ toolCount: number; isMock: boolean }>(`/mcp/servers/${id}/refresh`, { method: 'POST' }),
  deleteMcpServer: (id: string) => request<{ deleted: boolean }>(`/mcp/servers/${id}`, { method: 'DELETE' }),

  // 自动评测
  listEvalDatasets: () => request<import('../types').EvalDataset[]>('/eval/datasets'),
  createEvalDataset: (data: unknown) => request<import('../types').EvalDataset>('/eval/datasets', { method: 'POST', body: JSON.stringify(data) }),
  deleteEvalDataset: (id: string) => request<{ deleted: boolean }>(`/eval/datasets/${id}`, { method: 'DELETE' }),
  listEvalCases: (datasetId: string) => request<import('../types').EvalCase[]>(`/eval/datasets/${datasetId}/cases`),
  addEvalCase: (datasetId: string, data: unknown) => request<unknown>(`/eval/datasets/${datasetId}/cases`, { method: 'POST', body: JSON.stringify(data) }),
  deleteEvalCase: (id: string) => request<{ deleted: boolean }>(`/eval/cases/${id}`, { method: 'DELETE' }),
  runEval: (datasetId: string, data: unknown) => request<import('../types').EvalRun>(`/eval/datasets/${datasetId}/run`, { method: 'POST', body: JSON.stringify(data) }),
  listEvalRuns: (datasetId?: string) => request<import('../types').EvalRun[]>(`/eval/runs${datasetId ? `?datasetId=${datasetId}` : ''}`),
  getEvalRun: (id: string) => request<import('../types').EvalRun>(`/eval/runs/${id}`),
  getEvalResults: (id: string) => request<import('../types').EvalResult[]>(`/eval/runs/${id}/results`),
  // 演示模式下没有后端，指向随站点一起发布的静态报告
  getEvalReportUrl: (id: string) =>
    import.meta.env.VITE_DEMO_MODE === '1'
      ? `${import.meta.env.BASE_URL}demo/eval-report.md`
      : `/api/v1/eval/runs/${id}/report`,
  compareEvalRuns: (runA: string, runB: string) => request<import('../types').EvalCompare>('/eval/compare', {
    method: 'POST', body: JSON.stringify({ runA, runB }),
  }),

  // RAG 知识库
  listKnowledgeBases: () => request<import('../types').KnowledgeBase[]>('/rag/knowledge-bases'),
  createKnowledgeBase: (data: unknown) => request<import('../types').KnowledgeBase>('/rag/knowledge-bases', { method: 'POST', body: JSON.stringify(data) }),
  updateKnowledgeBase: (id: string, data: unknown) => request<unknown>(`/rag/knowledge-bases/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteKnowledgeBase: (id: string) => request<{ deleted: boolean }>(`/rag/knowledge-bases/${id}`, { method: 'DELETE' }),
  listDocuments: (kbId: string) => request<import('../types').KnowledgeDocument[]>(`/rag/knowledge-bases/${kbId}/documents`),
  uploadDocument: (kbId: string, name: string, base64: string, mimeType: string) =>
    request<import('../types').KnowledgeDocument>(`/rag/knowledge-bases/${kbId}/documents`, {
      method: 'POST', body: JSON.stringify({ name, base64, mimeType }),
    }),
  reindexDocument: (docId: string) => request<unknown>(`/rag/documents/${docId}/reindex`, { method: 'POST' }),
  deleteDocument: (docId: string) => request<{ deleted: boolean }>(`/rag/documents/${docId}`, { method: 'DELETE' }),
  listChunks: (kbId: string) => request<import('../types').ChunkRecord[]>(`/rag/knowledge-bases/${kbId}/chunks`),
  searchKb: (kbId: string, query: string, options?: { topK?: number; threshold?: number; rerank?: boolean }) =>
    request<import('../types').RetrieveResult>(`/rag/knowledge-bases/${kbId}/search`, {
      method: 'POST', body: JSON.stringify({ query, ...options }),
    }),
  getRagConfig: (agentId: string) => request<{ toolsConfig: unknown[]; ragConfig: import('../types').RagConfig }>(`/rag/agents/${agentId}/config`),
  updateRagConfig: (agentId: string, data: unknown) => request<unknown>(`/rag/agents/${agentId}/config`, { method: 'PATCH', body: JSON.stringify(data) }),

  // 安全护栏
  listGuardrailEvents: (params?: { eventType?: string; severity?: string; action?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.eventType) q.set('eventType', params.eventType);
    if (params?.severity) q.set('severity', params.severity);
    if (params?.action) q.set('action', params.action);
    if (params?.limit) q.set('pageSize', String(params.limit));
    const qs = q.toString();
    return request<{ list: import('../types').GuardrailEvent[]; total: number }>(`/guardrail/events${qs ? `?${qs}` : ''}`);
  },
  getGuardrailStats: () => request<import('../types').GuardrailStats>('/guardrail/stats'),
  testGuardrail: (data: { text: string; stage: 'input' | 'output'; config?: unknown }) =>
    request<import('../types').GuardrailCheckResult>('/guardrail/test', {
      method: 'POST', body: JSON.stringify(data),
    }),
  getGuardrailConfig: (agentId: string) =>
    request<{ agentId: string; agentName: string; config: import('../types').GuardrailConfig }>(
      `/guardrail/agents/${agentId}/config`),
  updateGuardrailConfig: (agentId: string, config: unknown) =>
    request<{ config: import('../types').GuardrailConfig }>(`/guardrail/agents/${agentId}/config`, {
      method: 'PATCH', body: JSON.stringify({ config }),
    }),

  // Prompt 实验室（阶段 B · 经 Node 代理到 Python ai-service）
  listPromptTemplates: () => request<import('../types').PromptTemplate[]>('/prompts/templates'),
  createPromptTemplate: (data: unknown) => request<{ id: number; name: string }>('/prompts/templates', {
    method: 'POST', body: JSON.stringify(data),
  }),
  listPromptVersions: (name: string) =>
    request<import('../types').PromptVersion[]>(`/prompts/${encodeURIComponent(name)}/versions`),
  getPublishedPrompt: (name: string) =>
    request<import('../types').PromptVersion>(`/prompts/${encodeURIComponent(name)}/published`),
  createPromptVersion: (name: string, data: unknown) =>
    request<import('../types').PromptVersion>(`/prompts/${encodeURIComponent(name)}/versions`, {
      method: 'POST', body: JSON.stringify(data),
    }),
  publishPromptVersion: (name: string, versionId: number, status: string) =>
    request<{ ok: boolean }>(`/prompts/${encodeURIComponent(name)}/versions/${versionId}/publish`, {
      method: 'POST', body: JSON.stringify({ status }),
    }),
  rollbackPrompt: (name: string, versionId: number) =>
    request<{ ok: boolean }>(`/prompts/${encodeURIComponent(name)}/rollback`, {
      method: 'POST', body: JSON.stringify({ versionId }),
    }),
  diffPrompt: (name: string, fromId: number, toId: number) =>
    request<{ diff: string }>(`/prompts/${encodeURIComponent(name)}/diff?from_id=${fromId}&to_id=${toId}`),
  renderPrompt: (name: string, versionId: number | null, variables: Record<string, unknown>) =>
    request<{ rendered: string }>(`/prompts/${encodeURIComponent(name)}/render`, {
      method: 'POST', body: JSON.stringify({ versionId, variables }),
    }),

  // A-B 实验
  listExperiments: (status?: string) =>
    request<import('../types').PromptExperiment[]>(`/experiments${status ? `?status=${status}` : ''}`),
  createExperiment: (data: unknown) =>
    request<import('../types').PromptExperiment>('/experiments', { method: 'POST', body: JSON.stringify(data) }),
  getExperiment: (id: number) => request<import('../types').PromptExperiment>(`/experiments/${id}`),
  evaluateExperiment: (id: number, autoPromote: boolean) =>
    request<import('../types').ExperimentEvaluation>(`/experiments/${id}/evaluate`, {
      method: 'POST', body: JSON.stringify({ autoPromote }),
    }),

  // 人工确认
  listReviews: (status = 'pending') => request<import('../types').ReviewRecord[]>(`/review/queue?status=${status}`),
  approveReview: (id: string, note?: string) => request<unknown>(`/review/queue/${id}/approve`, { method: 'POST', body: JSON.stringify({ note }) }),
  rejectReview: (id: string, note?: string) => request<unknown>(`/review/queue/${id}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
};
