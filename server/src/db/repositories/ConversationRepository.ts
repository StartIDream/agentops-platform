import type { Conversation, Message } from '../../types/index.js';
import { BaseRepository } from './BaseRepository.js';

export interface InsertMessageInput {
  id: string;
  conversationId: string;
  tenantId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  citations?: string;
  tokenPrompt?: number;
  tokenCompletion?: number;
  latencyMs?: number;
  status?: string;
}

export interface UpsertMemoryInput {
  id: string;
  tenantId: string;
  userId: string | null;
  conversationId: string;
  type: 'short_term' | 'long_term' | 'summary';
  key: string;
  value: string;
  importance?: number;
  sourceMessageId?: string | null;
}

/** conversations / messages / memories / feedback 的数据访问边界。 */
class ConversationRepository extends BaseRepository {
  create(input: {
    id: string;
    tenantId: string;
    agentId: string;
    title?: string | null;
    status?: string;
    userId?: string | null;
  }): void {
    this.execute(
      `INSERT INTO conversations
      (id, tenant_id, agent_id, user_id, title, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      input.id,
      input.tenantId,
      input.agentId,
      input.userId ?? null,
      input.title ?? null,
      input.status ?? 'active',
    );
  }

  list(
    tenantId: string,
    whereSql: string,
    params: unknown[],
    limit: number,
    offset: number,
  ): Conversation[] {
    return this.queryAll<Conversation>(
      `SELECT * FROM conversations WHERE ${whereSql}
      ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
  }

  count(tenantId: string, whereSql: string, params: unknown[]): number {
    return Number(
      this.queryOne<{ n: number }>(
        `SELECT COUNT(*) AS n FROM conversations WHERE ${whereSql}`,
        ...params,
      )?.n ?? 0,
    );
  }

  get(id: string, tenantId: string): Conversation | undefined {
    return this.queryOne<Conversation>(
      'SELECT * FROM conversations WHERE id = ? AND tenant_id = ?',
      id,
      tenantId,
    );
  }

  listMessages(conversationId: string, tenantId: string, limit: number, offset: number): Message[] {
    return this.queryAll<Message>(
      `SELECT * FROM messages
      WHERE conversation_id = ? AND tenant_id = ? ORDER BY created_at ASC LIMIT ? OFFSET ?`,
      conversationId,
      tenantId,
      limit,
      offset,
    );
  }

  listHistory(conversationId: string, limit = 10): Message[] {
    return this.queryAll<Message>(
      `SELECT * FROM (
      SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?
    ) ORDER BY created_at ASC`,
      conversationId,
      limit,
    );
  }

  getSummary(conversationId: string): string | null {
    return (
      this.queryOne<{ summary: string | null }>(
        'SELECT summary FROM conversations WHERE id = ?',
        conversationId,
      )?.summary ?? null
    );
  }

  /** 写入会话摘要（自动生成，供 ContextBuilder 下一轮注入）。 */
  setSummary(conversationId: string, summary: string): void {
    this.execute(
      "UPDATE conversations SET summary = ?, updated_at = datetime('now') WHERE id = ?",
      summary,
      conversationId,
    );
  }

  /** 最近 N 条已完成消息（ContextBuilder 组装历史上下文用，返回顺序为 DESC）。 */
  listRecentDoneMessages(conversationId: string, limit = 10): Message[] {
    return this.queryAll<Message>(
      `SELECT * FROM messages
      WHERE conversation_id = ? AND status = 'done'
      ORDER BY created_at DESC LIMIT ?`,
      conversationId,
      limit,
    );
  }

  insertMessage(input: InsertMessageInput): void {
    this.execute(
      `INSERT INTO messages
      (id, conversation_id, tenant_id, role, content, citations, token_prompt,
       token_completion, latency_ms, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      input.id,
      input.conversationId,
      input.tenantId,
      input.role,
      input.content,
      input.citations ?? '[]',
      input.tokenPrompt ?? 0,
      input.tokenCompletion ?? 0,
      input.latencyMs ?? 0,
      input.status ?? 'done',
    );
  }

  incrementMessageCount(conversationId: string): void {
    this.execute(
      "UPDATE conversations SET message_count = message_count + 1, updated_at = datetime('now') WHERE id = ?",
      conversationId,
    );
  }

  listMemorySummaries(
    conversationId: string,
    tenantId: string,
    limit = 3,
  ): Array<{ key: string; value: string }> {
    return this.queryAll<{ key: string; value: string }>(
      `SELECT key, value FROM memories
      WHERE conversation_id = ? AND tenant_id = ? AND type = 'summary'
        AND status = 'active' AND (expires_at IS NULL OR expires_at > datetime('now'))
      ORDER BY importance DESC, updated_at DESC LIMIT ?`,
      conversationId,
      tenantId,
      limit,
    );
  }

  upsertMemory(input: UpsertMemoryInput): void {
    const existing = this.queryOne<{ id: string }>(
      `SELECT id FROM memories
      WHERE tenant_id = ? AND conversation_id = ? AND type = ? AND key = ? AND status = 'active'`,
      input.tenantId,
      input.conversationId,
      input.type,
      input.key,
    );
    if (existing) {
      this.execute(
        `UPDATE memories SET value = ?, importance = ?, source_message_id = ?,
        access_count = access_count + 1, updated_at = datetime('now') WHERE id = ?`,
        input.value,
        input.importance ?? 0.5,
        input.sourceMessageId ?? null,
        existing.id,
      );
      return;
    }
    this.execute(
      `INSERT INTO memories
      (id, tenant_id, user_id, conversation_id, type, key, value, importance,
       source_message_id, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', datetime('now'), datetime('now'))`,
      input.id,
      input.tenantId,
      input.userId,
      input.conversationId,
      input.type,
      input.key,
      input.value,
      input.importance ?? 0.5,
      input.sourceMessageId ?? null,
    );
  }
}

export const conversationRepository = new ConversationRepository();
