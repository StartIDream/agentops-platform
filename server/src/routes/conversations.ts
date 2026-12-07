import { Router } from 'express';
import { z } from 'zod';
import { nanoid } from 'nanoid';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { agentRuntime } from '../core/agent/AgentRuntime.js';
import { engineRouter } from '../core/agent/EngineRouter.js';
import { agentRepository } from '../db/repositories/AgentRepository.js';
import { conversationRepository } from '../db/repositories/ConversationRepository.js';
import type { StreamEvent } from '../types/index.js';

export const conversationsRouter = Router();

const createSchema = z.object({
  agentId: z.string().min(1),
  title: z.string().optional(),
});

const messageSchema = z.object({
  content: z.string().min(1).max(8000),
  stream: z.boolean().default(true),
});

conversationsRouter.post('/', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误');
  const tenantId = requireTenant(req);
  if (!agentRepository.exists(parsed.data.agentId, tenantId)) {
    return fail(res, 40002, 404, 'Agent 不存在');
  }

  const id = `conv_${nanoid(14)}`;
  conversationRepository.create({
    id,
    tenantId,
    agentId: parsed.data.agentId,
    title: parsed.data.title ?? '新会话',
  });
  ok(
    res,
    { id, agentId: parsed.data.agentId, title: parsed.data.title ?? '新会话', status: 'active' },
    '创建成功',
  );
});

conversationsRouter.get('/', (req, res) => {
  const tenantId = requireTenant(req);
  const page = Number(req.query.page ?? 1);
  const pageSize = Math.min(Number(req.query.pageSize ?? 20), 100);
  const agentId = req.query.agentId as string | undefined;
  const where = agentId ? 'tenant_id = ? AND agent_id = ?' : 'tenant_id = ?';
  const params = agentId ? [tenantId, agentId] : [tenantId];
  const total = conversationRepository.count(tenantId, where, params);
  const list = conversationRepository.list(
    tenantId,
    where,
    params,
    pageSize,
    (page - 1) * pageSize,
  );
  ok(res, { list, total, page, pageSize, hasMore: page * pageSize < total });
});

conversationsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const conv = conversationRepository.get(req.params.id, tenantId);
  if (!conv) return fail(res, 40002, 404, '会话不存在');
  ok(res, conv);
});

conversationsRouter.get('/:id/messages', (req, res) => {
  const tenantId = requireTenant(req);
  const list = conversationRepository.listMessages(req.params.id, tenantId, 100, 0);
  ok(res, { list, total: list.length, page: 1, pageSize: 100, hasMore: false });
});

/** 流式对话（SSE） */
conversationsRouter.post('/:id/messages', async (req, res) => {
  const parsed = messageSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);

  const conv = conversationRepository.get(req.params.id, tenantId);
  if (!conv) return fail(res, 40002, 404, '会话不存在');
  const agent = agentRepository.getForTenant(conv.agent_id, tenantId);
  if (!agent) return fail(res, 40002, 404, 'Agent 不存在');

  // 保存用户消息
  conversationRepository.insertMessage({
    id: `msg_${nanoid(12)}`,
    conversationId: conv.id,
    tenantId,
    role: 'user',
    content: parsed.data.content,
  });
  conversationRepository.incrementMessageCount(conv.id);

  // 阶段 B 双引擎：langgraph 模式下转发到 Python ai-service，SSE 透传，前端零改动
  if (engineRouter.enabled) {
    return engineRouter.proxy(
      {
        conversationId: conv.id,
        tenantId,
        agentId: agent.id,
        userId: req.user?.id ?? null,
        content: parsed.data.content,
        stream: parsed.data.stream,
      },
      req,
      res,
    );
  }

  if (!parsed.data.stream) {
    // 非流式：收集所有事件后一次性返回
    let answer = '';
    let traceId = '';
    let messageId = '';
    const events: StreamEvent[] = [];
    await agentRuntime.run({
      agent,
      conversationId: conv.id,
      tenantId,
      userId: req.user?.id ?? null,
      input: parsed.data.content,
      signal: new AbortController().signal,
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'trace') traceId = e.traceId;
        if (e.type === 'token') answer += e.delta;
        if (e.type === 'done') messageId = e.messageId;
      },
    });
    return ok(res, { messageId, traceId, content: answer, events });
  }

  // SSE 流式
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const controller = new AbortController();
  // 用 res.on('close') 检测客户端真正断开；req.on('close') 在请求体读完即触发，会误中断循环
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const send = (e: StreamEvent) => {
    res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  };

  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  try {
    await agentRuntime.run({
      agent,
      conversationId: conv.id,
      tenantId,
      userId: req.user?.id ?? null,
      input: parsed.data.content,
      signal: controller.signal,
      onEvent: send,
    });
  } finally {
    clearInterval(keepAlive);
    res.end();
  }
});

conversationsRouter.post('/:id/interrupt', (req, res) => {
  // D4 简化版：中断由客户端断开 SSE 连接触发（req.on('close')）
  ok(res, { interrupted: true }, '已发送中断信号');
});
