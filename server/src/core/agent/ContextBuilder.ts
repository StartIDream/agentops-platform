import type { Agent } from '../../types/index.js';
import { db } from '../../db/client.js';
import type { ChatOptions } from '../llm/LLMClient.js';

export class ContextBuilder {
  build(agent: Agent, conversationId: string, input: string): ChatOptions['messages'] {
    const messages: ChatOptions['messages'] = [];

    // 会话摘要（D12 会做自动生成，此处先读取已有摘要）
    const conv = db.prepare('SELECT summary FROM conversations WHERE id = ?').get(conversationId) as
      | { summary: string | null } | undefined;
    if (conv?.summary) {
      messages.push({ role: 'user', content: `[会话摘要] ${conv.summary}` });
    }

    // 最近 10 条历史消息
    const history = db.prepare(`
      SELECT role, content, tool_calls FROM messages
      WHERE conversation_id = ? AND status = 'done'
      ORDER BY created_at DESC LIMIT 10
    `).all(conversationId) as Array<{ role: string; content: string; tool_calls: string }>;

    for (const m of history.reverse()) {
      if (m.role === 'user') {
        messages.push({ role: 'user', content: m.content });
      } else if (m.role === 'assistant' && m.content) {
        messages.push({ role: 'assistant', content: m.content });
      }
    }

    messages.push({ role: 'user', content: input });
    return messages;
  }
}

export const contextBuilder = new ContextBuilder();
