export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data: T | null;
  requestId: string;
  timestamp: string;
}

export class ApiError extends Error {
  constructor(
    public code: number,
    public httpStatus: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Agent {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  mode: 'react' | 'plan_execute' | 'workflow';
  model_provider: string;
  model_name: string;
  temperature: number;
  max_tokens: number;
  system_prompt: string;
  workflow_dag: string | null;
  guardrail_config: string;
  memory_enabled: number;
  fallback_agent_id: string | null;
  status: 'draft' | 'published' | 'archived';
  created_at: string;
  updated_at: string;
}

export interface AgentVersion {
  id: string;
  agent_id: string;
  version_no: number;
  system_prompt: string;
  tools_config: string;
  rag_config: string;
  model_config: string;
  is_active: number;
}

export interface Conversation {
  id: string;
  tenant_id: string;
  agent_id: string;
  title: string | null;
  status: string;
  summary: string | null;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  tool_calls: string;
  citations: string;
  token_prompt: number;
  token_completion: number;
  latency_ms: number;
  status: string;
  created_at: string;
}

export type StreamEvent =
  | { type: 'trace'; traceId: string }
  | { type: 'thinking'; delta: string }
  | { type: 'token'; delta: string }
  | { type: 'tool_call'; toolName: string; arguments: unknown; executionId: string }
  | { type: 'tool_result'; executionId: string; result: unknown; status: string }
  | { type: 'citation'; chunkId: string; docName: string; snippet: string; score: number }
  | {
      type: 'guardrail';
      stage: 'input' | 'output';
      action: 'blocked' | 'sanitized' | 'allowed' | 'escalated';
      eventType: string;
      ruleName: string;
      severity: string;
      message: string;
      matches: number;
      replacement?: string;
    }
  | { type: 'review_required'; reviewId: string; reason: string; riskLevel: string }
  | {
      type: 'done';
      messageId: string;
      usage: Usage;
      cost: number;
      latencyMs: number;
      lowConfidence?: boolean;
    }
  | { type: 'error'; code: number; message: string };

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatRequest {
  content: string;
  stream?: boolean;
}

export interface AuthedUser {
  id: string;
  tenantId: string;
  username: string;
  role: string;
}
