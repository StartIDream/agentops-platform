import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDb } from '../../src/db/client.js';
import { conversationRepository } from '../../src/db/repositories/ConversationRepository.js';
import { agentRepository } from '../../src/db/repositories/AgentRepository.js';
import { summaryService, heuristicSummary } from '../../src/core/agent/SummaryService.js';

const TENANT = 'demo';

function makeConversation(): string {
  const agents = agentRepository.list(TENANT);
  const agentId = agents[0]?.id;
  expect(agentId).toBeTruthy();
  const id = `conv_sum_${randomBytes(5).toString('hex')}`;
  conversationRepository.create({
    id,
    tenantId: TENANT,
    agentId: agentId!,
    title: '摘要测试会话',
    userId: null,
  });
  return id;
}

beforeAll(() => initDb());
afterAll(() => db.close());

describe('heuristicSummary 提取式摘要', () => {
  it('把 Q/A 压成要点，截断过长内容', () => {
    const s = heuristicSummary([
      { role: 'user', content: '退款多久到账' },
      { role: 'assistant', content: '一般 3 到 5 个工作日原路退回。' },
    ]);
    expect(s).toContain('退款多久到账');
    expect(s).toContain('3 到 5 个工作日');
    expect(s.length).toBeLessThanOrEqual(130);
  });

  it('空消息返回空串', () => {
    expect(heuristicSummary([])).toBe('');
  });
});

describe('SummaryService.generateIfNeeded', () => {
  it('消息不足阈值时不生成摘要', async () => {
    const id = makeConversation();
    conversationRepository.insertMessage({
      id: 'msg_sum_single',
      conversationId: id,
      tenantId: TENANT,
      role: 'user',
      content: '你好',
    });
    const result = await summaryService.generateIfNeeded(id, TENANT);
    expect(result).toBeNull();
    expect(conversationRepository.getSummary(id)).toBeNull();
  });

  it('一问一答后生成摘要并落库', async () => {
    const id = makeConversation();
    conversationRepository.insertMessage({
      id: 'msg_sum_q',
      conversationId: id,
      tenantId: TENANT,
      role: 'user',
      content: '电子发票怎么开',
    });
    conversationRepository.insertMessage({
      id: 'msg_sum_a',
      conversationId: id,
      tenantId: TENANT,
      role: 'assistant',
      content: '在订单详情页申请发票，24 小时内发送到邮箱。',
    });
    const result = await summaryService.generateIfNeeded(id, TENANT);
    expect(result).toBeTruthy();
    expect(result).toContain('电子发票');
    const stored = conversationRepository.getSummary(id);
    expect(stored).toBe(result);
  });

  it('已有摘要时不重复生成（幂等）', async () => {
    const id = makeConversation();
    conversationRepository.insertMessage({
      id: 'msg_sum2_q',
      conversationId: id,
      tenantId: TENANT,
      role: 'user',
      content: '退货政策',
    });
    conversationRepository.insertMessage({
      id: 'msg_sum2_a',
      conversationId: id,
      tenantId: TENANT,
      role: 'assistant',
      content: '七天无理由退货。',
    });
    const first = await summaryService.generateIfNeeded(id, TENANT);
    conversationRepository.setSummary(id, '人工改写的摘要');
    const second = await summaryService.generateIfNeeded(id, TENANT);
    expect(first).toBeTruthy();
    expect(second).toBeNull();
    expect(conversationRepository.getSummary(id)).toBe('人工改写的摘要');
  });
});
