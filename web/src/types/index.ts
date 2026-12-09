export interface ApiResult<T> {
  code: number;
  message: string;
  data: T;
  requestId: string;
  timestamp: string;
}

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  mode: string;
  model_name: string;
  system_prompt: string;
  status: string;
  updated_at: string;
  versions?: unknown[];
}

export interface Conversation {
  id: string;
  agent_id: string;
  title: string | null;
  status: string;
  message_count: number;
  updated_at: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  thinking?: string;
  toolCalls?: Array<{ toolName: string; arguments: unknown; executionId: string }>;
  toolResults?: Array<{ executionId: string; result: unknown; status: string }>;
  usage?: { promptTokens: number; completionTokens: number };
  latencyMs?: number;
  streaming?: boolean;
  citations?: Array<{ chunkId: string; docName: string; snippet: string; score: number }>;
  lowConfidence?: boolean;
  expandedCitation?: string | null;
  guardrailEvents?: Array<{
    stage: 'input' | 'output'; action: GuardrailAction; eventType: string;
    ruleName: string; severity: string; message: string;
  }>;
}

export type StreamEventType =
  | 'trace' | 'thinking' | 'token' | 'tool_call' | 'tool_result'
  | 'citation' | 'guardrail' | 'review_required' | 'done' | 'error';

export type GuardrailEventType = 'prompt_injection' | 'pii' | 'sensitive_word' | 'tool_abuse' | 'data_leak';
export type GuardrailAction = 'blocked' | 'sanitized' | 'allowed' | 'escalated';

export interface GuardrailEvent {
  id: string;
  tenant_id: string;
  conversation_id: string | null;
  trace_id: string | null;
  rule_name: string;
  event_type: GuardrailEventType;
  severity: 'low' | 'medium' | 'high';
  input_snippet: string;
  action: GuardrailAction;
  detail: string;
  created_at: string;
  stage?: 'input' | 'output';
}

export interface GuardrailStats {
  total: number;
  blocked: number;
  byType: Record<string, number>;
  byAction: Record<string, number>;
  bySeverity: Record<string, number>;
  daily: Array<{ day: string; n: number }>;
}

export interface GuardrailConfig {
  enabled: boolean;
  promptInjection: { enabled: boolean; useLlmClassifier: boolean; action: 'blocked' | 'escalated' };
  pii: { enabled: boolean; types: string[]; action: 'sanitized' | 'blocked' };
  sensitiveWords: { enabled: boolean; words: string[]; action: 'blocked' | 'escalated'; severity: string };
  dataLeak: { enabled: boolean; action: 'blocked' | 'sanitized'; patterns: string[] };
  toolPolicy: { enabled: boolean; deniedTools: string[]; confirmTools: string[] };
}

export interface GuardrailCheckResult {
  allowed: boolean;
  action: GuardrailAction;
  text: string;
  matches: Array<{
    ruleName: string; eventType: GuardrailEventType; severity: string;
    action: GuardrailAction; snippet: string; detail: Record<string, unknown>;
  }>;
  reason: string;
}

export interface ToolRecord {
  id: string;
  name: string;
  display_name: string;
  description: string;
  source: string;
  schema_json: string;
  endpoint: string | null;
  timeout_ms: number;
  require_confirmation: number;
  enabled: number;
  created_at: string;
}

export interface ToolExecResult {
  executionId: string;
  toolName: string;
  status: string;
  result: unknown;
}

export interface ToolExecRecord {
  id: string;
  tool_name: string;
  arguments: string;
  result: string;
  status: string;
  error: string | null;
  latency_ms: number;
  created_at: string;
}

export interface EvalDataset {
  id: string;
  name: string;
  description: string | null;
  agent_id: string | null;
  version: number;
  case_count: number;
  enabled_cases?: number;
  run_count?: number;
  created_at: string;
}

export interface EvalCase {
  id: string;
  dataset_id: string;
  input_text: string;
  expected_output: string | null;
  expected_tool_calls: string;
  expected_citations: string;
  tags: string;
  difficulty: string;
  enabled: number;
}

export interface EvalRun {
  id: string;
  dataset_id: string;
  agent_id: string;
  name: string | null;
  status: string;
  total_cases: number;
  passed_cases: number;
  avg_score: number;
  metrics: string;
  started_at: string;
  finished_at: string | null;
  dataset_name?: string;
  agent_name?: string;
}

export interface JudgeScores {
  correctness: number;
  relevance: number;
  hallucination: number;
  tone: number;
  overall: number;
  reason: string;
  judgeMode: 'llm' | 'heuristic';
}

export interface EvalResult {
  id: string;
  case_id: string;
  input_text: string;
  expected_output: string | null;
  output_text: string | null;
  tool_calls: string;
  citations: string;
  scores: string;
  overall_score: number;
  passed: number;
  judge_reason: string | null;
  latency_ms: number;
  token_prompt: number;
  token_completion: number;
  error: string | null;
}

export interface EvalCompare {
  runA: EvalRun;
  runB: EvalRun;
  metricsA: Record<string, number>;
  metricsB: Record<string, number>;
  deltas: Record<string, number>;
  cases: Array<{ caseId: string; inputText: string; scoreA: number; scoreB: number; delta: number }>;
}

export interface TraceRecord {
  id: string;
  conversation_id: string | null;
  agent_id: string | null;
  status: string;
  input_text: string | null;
  output_text: string | null;
  total_latency_ms: number;
  token_prompt: number;
  token_completion: number;
  cost_cny: number;
  model_name: string | null;
  error: string | null;
  created_at: string;
}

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
  trace: TraceRecord;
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

export interface TraceMetrics {
  days: number;
  requestCount: number;
  successRate: number;
  latency: { avg: number; p50: number; p95: number; p99: number };
  tokens: { prompt: number; completion: number };
  costCny: number;
  tools: { total: number; successRate: number; byStatus: Record<string, number> };
  daily: Array<{ day: string; requests: number; avg_latency_ms: number; tokens: number }>;
}

export interface KnowledgeBase {
  id: string;
  name: string;
  description: string | null;
  chunk_size: number;
  chunk_overlap: number;
  top_k: number;
  similarity_threshold: number;
  rerank_enabled: number;
  status: string;
  doc_count: number;
  chunk_count: number;
  created_at: string;
}

export interface KnowledgeDocument {
  id: string;
  name: string;
  file_type: string;
  file_size: number;
  status: string;
  chunk_count: number;
  version: number;
  error: string | null;
  created_at: string;
}

export interface ChunkRecord {
  id: string;
  document_id: string;
  content: string;
  chunk_index: number;
  token_count: number;
  metadata: string;
  embedding_model: string;
  created_at: string;
}

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentName: string;
  heading: string;
  content: string;
  snippet: string;
  score: number;
  bm25Score: number;
  vectorScore: number;
  rrfScore: number;
  rerankScore: number | null;
}

export interface RetrieveResult {
  query: string;
  chunks: RetrievedChunk[];
  lowConfidence: boolean;
  threshold: number;
  vectorFloor: number;
  embeddingMode: 'api' | 'mock';
  elapsedMs: number;
  stages: { bm25: number; vector: number; fused: number; reranked: number };
}

export interface RagConfig {
  enabled?: boolean;
  knowledgeBaseIds?: string[];
  topK?: number;
  threshold?: number;
}

export interface ReviewRecord {
  id: string;
  type: string;
  risk_level: string;
  title: string | null;
  payload: string;
  status: string;
  created_at: string;
}

// Prompt 实验室（阶段 B）
export interface PromptTemplate {
  id: number;
  name: string;
  scene: string;
  description: string | null;
  owner: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface PromptVersion {
  id: number;
  template_id: number;
  version_no: number;
  content: string;
  content_hash: string;
  variables: string[];
  parent_id: number | null;
  change_note: string | null;
  author: string | null;
  status: string;
  created_at: string;
}

export interface PromptExperiment {
  id: number;
  template_id: number;
  name: string | null;
  variant_a: number;
  variant_b: number;
  traffic_split: number;
  metric: string;
  sample_min: number;
  start_at: string;
  end_at: string | null;
  result: ExperimentEvaluation | null;
  winner: number | null;
  status: string;
}

export interface ExperimentEvaluation {
  n_a: number;
  n_b: number;
  mean_a: number;
  mean_b: number;
  lift: number;
  t_stat: number;
  p_value: number;
  significant: boolean;
  ci95: [number, number];
  winner: number | null;
  auto_promoted: boolean;
}
