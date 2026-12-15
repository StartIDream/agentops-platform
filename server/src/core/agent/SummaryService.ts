/**
 * 会话摘要自动生成。
 *
 * 设计要点：
 * - 触发条件：会话尚无摘要，且已完成消息数达到阈值（避免单轮就生成）；
 * - 真实模式：调用 LLM 生成不超过 120 字的中文摘要；
 * - Mock 模式：提取式启发式（取前若干轮 Q/A 首句），零成本、可离线验证；
 * - 失败静默：摘要是上下文增强，任何异常都不影响主对话链路；
 * - 生成结果写入 conversations.summary，下一轮由 ContextBuilder 读取注入。
 */
import { config } from '../../config/index.js';
import { conversationRepository } from '../../db/repositories/ConversationRepository.js';
import { llm } from '../llm/LLMClient.js';

const MIN_MESSAGES = 2; // 至少一问一答
const MAX_SUMMARY_CHARS = 120;

/** 提取式摘要：把最近若干轮 Q/A 压成要点句，Mock 模式下无需 LLM。 */
export function heuristicSummary(messages: Array<{ role: string; content: string }>): string {
  const pairs: string[] = [];
  let pendingQ = '';
  for (const m of messages) {
    if (m.role === 'user') {
      pendingQ = m.content.trim();
    } else if (m.role === 'assistant' && pendingQ && m.content.trim()) {
      pairs.push(`用户问「${clip(pendingQ, 30)}」→ 答复要点：${clip(m.content.trim(), 50)}`);
      pendingQ = '';
      if (pairs.length >= 3) break;
    }
  }
  const text = pairs.join('；') || messages.map((m) => clip(m.content.trim(), 40)).join('；');
  return clip(text, MAX_SUMMARY_CHARS);
}

function clip(s: string, n: number): string {
  const oneLine = s.replace(/\s+/g, ' ');
  return oneLine.length > n ? oneLine.slice(0, n) + '…' : oneLine;
}

class SummaryService {
  /**
   * 若满足条件则生成并写入摘要，返回摘要文本；不满足或失败返回 null。
   * 由对话落库后异步调用，fire-and-forget。
   */
  async generateIfNeeded(conversationId: string, tenantId: string): Promise<string | null> {
    try {
      if (conversationRepository.getSummary(conversationId)) return null;
      const messages = conversationRepository.listRecentDoneMessages(conversationId, 12);
      if (messages.length < MIN_MESSAGES) return null;

      // listRecentDoneMessages 返回 DESC，转为时间正序
      const ordered = [...messages].reverse().map((m) => ({ role: m.role, content: m.content }));
      const summary = config.useMockLLM
        ? heuristicSummary(ordered)
        : await this.generateByLLM(ordered, tenantId);

      if (!summary) return null;
      conversationRepository.setSummary(conversationId, summary);
      return summary;
    } catch {
      // 摘要失败不影响主链路
      return null;
    }
  }

  private async generateByLLM(
    messages: Array<{ role: string; content: string }>,
    tenantId: string,
  ): Promise<string> {
    const transcript = messages
      .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`)
      .join('\n')
      .slice(0, 2000);
    const result = await llm.chat({
      systemPrompt:
        '你是会话摘要器。用不超过120字的中文概括下面的对话要点，只输出摘要本身，不要解释。',
      messages: [{ role: 'user', content: transcript }],
      temperature: 0,
    });
    return clip(result.content.trim(), MAX_SUMMARY_CHARS);
  }
}

export const summaryService = new SummaryService();
