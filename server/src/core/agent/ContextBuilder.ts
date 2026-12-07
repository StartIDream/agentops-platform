import type { Agent } from '../../types/index.js';
import { conversationRepository } from '../../db/repositories/ConversationRepository.js';
import type { ChatOptions } from '../llm/LLMClient.js';

export class ContextBuilder {
  build(agent: Agent, conversationId: string, input: string): ChatOptions['messages'] {
    const messages: ChatOptions['messages'] = [];

    // 会话摘要（D12 会做自动生成，此处先读取已有摘要）
    const summary = conversationRepository.getSummary(conversationId);
    if (summary) {
      messages.push({ role: 'user', content: `[会话摘要] ${summary}` });
    }

    // 记忆片段（summary / short_term）：作为一条系统提示注入，帮助多轮上下文连贯
    const memories = conversationRepository.listMemorySummaries(conversationId, agent.tenant_id, 3);
    if (memories.length) {
      const block = memories.map((m) => `- ${m.key}: ${m.value}`).join('\n');
      messages.push({ role: 'user', content: `[已知信息]\n${block}` });
    }

    // 最近 10 条历史消息
    const history = conversationRepository.listRecentDoneMessages(conversationId, 10);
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
