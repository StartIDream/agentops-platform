import { BaseRepository } from './BaseRepository.js';

const TOOL_UPDATE_COLUMNS = new Set([
  'name',
  'display_name',
  'description',
  'source',
  'schema_json',
  'endpoint',
  'http_method',
  'timeout_ms',
  'require_confirmation',
  'enabled',
  'config',
]);

export interface ApiKeyRow {
  id: string;
  tenant_id: string;
  user_id: string | null;
  name: string;
  role: string | null;
  scopes: string | null;
  rate_limit: number;
  quota_daily: number;
  expires_at: string | null;
  revoked: number;
}

export type ReviewRow = {
  id: string;
  tenant_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  type: string;
  risk_level: string;
  title: string | null;
  payload: string;
  conversation_id: string | null;
  message_id: string | null;
  trace_id: string | null;
};

export type ToolConfigRow = {
  id: string;
  tenant_id: string;
  name: string;
  display_name: string;
  description: string;
  source: string;
  schema_json: string;
  endpoint: string | null;
  http_method: string;
  auth_config: string;
  timeout_ms: number;
  require_confirmation: number;
  enabled: number;
  mcp_server_url: string | null;
};

/** users / api_keys / audit_logs / guardrail_events / review_queue / tools / tool_executions / mcp_servers 的数据访问边界。 */
class GovernanceRepository extends BaseRepository {
  // ---------- users & api_keys ----------
  findUserByUsername(tenantId: string, username: string) {
    return this.queryOne(
      'SELECT * FROM users WHERE tenant_id = ? AND username = ?',
      tenantId,
      username,
    );
  }

  createUser(input: {
    id: string;
    tenantId: string;
    username: string;
    displayName: string;
    passwordHash: string;
    role?: string;
  }): void {
    this.execute(
      `INSERT INTO users
      (id, tenant_id, username, display_name, password_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
      input.id,
      input.tenantId,
      input.username,
      input.displayName,
      input.passwordHash,
      input.role ?? 'agent',
    );
  }

  touchUserLogin(id: string): void {
    this.execute("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", id);
  }

  findActiveApiKeyByHash(keyHash: string): ApiKeyRow | undefined {
    return this.queryOne<ApiKeyRow>(
      `SELECT k.id, k.tenant_id, k.user_id, k.name, u.role,
      k.scopes, k.rate_limit, k.quota_daily, k.expires_at, k.revoked
      FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
      WHERE k.key_hash = ? AND k.revoked = 0
        AND (k.expires_at IS NULL OR k.expires_at > datetime('now'))
      LIMIT 1`,
      keyHash,
    );
  }

  touchApiKey(id: string): void {
    this.execute("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?", id);
  }

  // ---------- audit ----------
  recordAudit(input: {
    id: string;
    tenantId: string;
    actorId?: string | null;
    actorType?: 'user' | 'agent' | 'system' | 'api_key';
    action: string;
    resourceType: string;
    resourceId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    before?: string | null;
    after?: string | null;
  }): void {
    this.execute(
      `INSERT INTO audit_logs
      (id, tenant_id, actor_id, actor_type, action, resource_type, resource_id,
       ip, user_agent, before, after, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      input.id,
      input.tenantId,
      input.actorId ?? null,
      input.actorType ?? 'system',
      input.action,
      input.resourceType,
      input.resourceId ?? null,
      input.ip ?? null,
      input.userAgent ?? null,
      input.before ?? null,
      input.after ?? null,
    );
  }

  listAuditLogs(tenantId: string, limit = 100) {
    return this.queryAll(
      `SELECT * FROM audit_logs WHERE tenant_id = ?
      ORDER BY created_at DESC LIMIT ?`,
      tenantId,
      limit,
    );
  }

  // ---------- guardrail events ----------
  insertGuardrailEvent(input: {
    id: string;
    tenantId: string;
    conversationId?: string | null;
    traceId?: string | null;
    messageId?: string | null;
    ruleName: string;
    eventType: string;
    severity: string;
    snippet: string;
    action: string;
    detail: unknown;
  }): void {
    this.execute(
      `INSERT INTO guardrail_events
      (id, tenant_id, conversation_id, trace_id, message_id, rule_name, event_type,
       severity, input_snippet, action, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      input.id,
      input.tenantId,
      input.conversationId ?? null,
      input.traceId ?? null,
      input.messageId ?? null,
      input.ruleName,
      input.eventType,
      input.severity,
      input.snippet,
      input.action,
      JSON.stringify(input.detail),
    );
  }

  listGuardrailEvents(whereSql: string, params: unknown[], limit: number, offset: number) {
    return this.queryAll(
      `SELECT * FROM guardrail_events WHERE ${whereSql}
      ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
  }

  countGuardrailEvents(whereSql: string, params: unknown[]): number {
    return Number(
      this.queryOne<{ n: number }>(
        `SELECT COUNT(*) AS n FROM guardrail_events WHERE ${whereSql}`,
        ...params,
      )?.n ?? 0,
    );
  }

  groupGuardrailEvents(
    column: 'event_type' | 'severity' | 'action',
    whereSql: string,
    params: unknown[],
  ) {
    return this.queryAll(
      `SELECT ${column} AS key, COUNT(*) AS n FROM guardrail_events
      WHERE ${whereSql} GROUP BY ${column}`,
      ...params,
    );
  }

  guardrailDaily(tenantId: string) {
    return this.queryAll(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n
      FROM guardrail_events WHERE tenant_id = ? GROUP BY day ORDER BY day`,
      tenantId,
    );
  }

  // ---------- tools & executions ----------
  listTools(tenantId: string) {
    return this.queryAll(
      'SELECT * FROM tools WHERE tenant_id = ? ORDER BY created_at DESC',
      tenantId,
    );
  }

  listEnabledTools(): ToolConfigRow[] {
    return this.queryAll<ToolConfigRow>('SELECT * FROM tools WHERE enabled = 1');
  }

  findToolByName(tenantId: string, name: string) {
    return this.queryOne('SELECT id FROM tools WHERE tenant_id = ? AND name = ?', tenantId, name);
  }

  createTool(input: Record<string, unknown>): void {
    this.execute(
      `INSERT INTO tools
      (id, tenant_id, name, display_name, description, source, schema_json, endpoint,
       http_method, auth_config, timeout_ms, require_confirmation, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      input.id,
      input.tenantId,
      input.name,
      input.displayName,
      input.description ?? null,
      input.source ?? 'code',
      input.schemaJson ?? '{}',
      input.endpoint ?? null,
      input.httpMethod ?? 'POST',
      input.authConfig ?? '{}',
      input.timeoutMs ?? 10000,
      input.requireConfirmation ?? 0,
      input.enabled ?? 1,
    );
  }

  getTool(id: string, tenantId: string) {
    return this.queryOne('SELECT * FROM tools WHERE id = ? AND tenant_id = ?', id, tenantId);
  }

  updateTool(id: string, fields: Record<string, unknown>): number {
    const entries = Object.entries(fields).filter(([key]) => TOOL_UPDATE_COLUMNS.has(key));
    if (!entries.length) return 0;
    const sets = [...entries.map(([key]) => `${key} = ?`), "updated_at = datetime('now')"];
    return this.execute(
      `UPDATE tools SET ${sets.join(', ')} WHERE id = ?`,
      ...entries.map(([, value]) => value),
      id,
    ).changes;
  }

  deleteTool(id: string, tenantId: string): number {
    return this.execute('DELETE FROM tools WHERE id = ? AND tenant_id = ?', id, tenantId).changes;
  }

  listToolExecutions(tenantId: string, toolName?: string, limit = 100) {
    return toolName
      ? this.queryAll(
          `SELECT * FROM tool_executions WHERE tenant_id = ? AND tool_name = ?
          ORDER BY created_at DESC LIMIT ?`,
          tenantId,
          toolName,
          limit,
        )
      : this.queryAll(
          `SELECT * FROM tool_executions WHERE tenant_id = ?
          ORDER BY created_at DESC LIMIT ?`,
          tenantId,
          limit,
        );
  }

  findCachedToolExecution(tenantId: string, toolName: string, idempotencyKey: string) {
    return this.queryOne<{ result: string }>(
      `SELECT result FROM tool_executions
      WHERE tenant_id = ? AND tool_name = ? AND idempotency_key = ?
        AND status IN ('success', 'cached') AND created_at >= datetime('now', '-30 seconds')
      ORDER BY created_at DESC LIMIT 1`,
      tenantId,
      toolName,
      idempotencyKey,
    );
  }

  conversationExists(id: string): boolean {
    return Boolean(this.queryOne('SELECT 1 FROM conversations WHERE id = ?', id));
  }

  traceExists(id: string): boolean {
    return Boolean(this.queryOne('SELECT 1 FROM traces WHERE id = ?', id));
  }

  insertToolExecution(input: Record<string, unknown>): void {
    this.execute(
      `INSERT INTO tool_executions
      (id, tenant_id, conversation_id, trace_id, tool_name, arguments, result, status,
       latency_ms, error, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      input.id,
      input.tenantId,
      input.conversationId ?? null,
      input.traceId ?? null,
      input.toolName,
      input.arguments ?? '{}',
      input.result ?? '{}',
      input.status ?? 'success',
      input.latencyMs ?? 0,
      input.error ?? null,
      input.idempotencyKey ?? null,
    );
  }

  updateToolExecution(id: string, result: string, status: string, error?: string | null): void {
    this.execute(
      `UPDATE tool_executions SET result = ?, status = ?, error = ? WHERE id = ?`,
      result,
      status,
      error ?? null,
      id,
    );
  }

  // ---------- review queue ----------
  createReview(input: Record<string, unknown>): void {
    this.execute(
      `INSERT INTO review_queue
      (id, tenant_id, conversation_id, message_id, trace_id, type, risk_level, title,
       payload, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now'))`,
      input.id,
      input.tenantId,
      input.conversationId ?? null,
      input.messageId ?? null,
      input.traceId ?? null,
      input.type,
      input.riskLevel,
      input.title,
      input.payload ?? '{}',
    );
  }

  getPendingReview(reviewId: string): ReviewRow | undefined {
    return this.queryOne<ReviewRow>(
      "SELECT * FROM review_queue WHERE id = ? AND status = 'pending'",
      reviewId,
    );
  }

  expireReview(reviewId: string): void {
    this.execute(
      "UPDATE review_queue SET status = 'expired', resolved_at = datetime('now') WHERE id = ? AND status = 'pending'",
      reviewId,
    );
  }

  decideReview(
    reviewId: string,
    status: 'approved' | 'rejected',
    reviewerId: string | null,
    note?: string,
  ): number {
    return this.execute(
      `UPDATE review_queue SET status = ?, reviewer_id = ?, review_note = ?,
      resolved_at = datetime('now') WHERE id = ?`,
      status,
      reviewerId,
      note ?? null,
      reviewId,
    ).changes;
  }

  listReviews(tenantId: string, status: string): ReviewRow[] {
    return this.queryAll<ReviewRow>(
      `SELECT * FROM review_queue WHERE tenant_id = ? AND status = ?
      ORDER BY created_at DESC`,
      tenantId,
      status,
    );
  }

  getReview(reviewId: string, tenantId: string): ReviewRow | undefined {
    return this.queryOne<ReviewRow>(
      'SELECT * FROM review_queue WHERE id = ? AND tenant_id = ?',
      reviewId,
      tenantId,
    );
  }

  // ---------- MCP servers ----------
  listMcpServers(tenantId: string) {
    return this.queryAll(
      'SELECT * FROM mcp_servers WHERE tenant_id = ? ORDER BY created_at DESC',
      tenantId,
    );
  }

  getMcpServer(id: string, tenantId: string) {
    return this.queryOne('SELECT * FROM mcp_servers WHERE id = ? AND tenant_id = ?', id, tenantId);
  }

  createMcpServer(input: Record<string, unknown>): void {
    this.execute(
      `INSERT INTO mcp_servers
      (id, tenant_id, name, url, transport, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      input.id,
      input.tenantId,
      input.name,
      input.url,
      input.transport ?? 'sse',
      input.status ?? 'disconnected',
    );
  }

  updateMcpStatus(id: string, status: string, toolCount: number, lastError: string | null): void {
    this.execute(
      `UPDATE mcp_servers SET status = ?, tool_count = ?, last_error = ?,
      updated_at = datetime('now') WHERE id = ?`,
      status,
      toolCount,
      lastError,
      id,
    );
  }

  deleteMcpServer(id: string, tenantId: string): number {
    return this.execute('DELETE FROM mcp_servers WHERE id = ? AND tenant_id = ?', id, tenantId)
      .changes;
  }
}

export const governanceRepository = new GovernanceRepository();
