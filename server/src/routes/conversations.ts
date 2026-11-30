import { Router } from 'express';
import { z } from 'zod';
import { nanoid } from 'nanoid';
import { db } from '../db/client.js';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { agentRuntime } from '../core/agent/AgentRuntime.js';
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
  const agent = db.prepare('SELECT id FROM agents WHERE id = ? AND tenant_id = ?')
    .get(parsed.data.agentId, tenantId);
  if (!agent) return fail(res, 40002, 404, 'Agent 不存在');

  const id = `conv_${nanoid(14)}`;
  db.prepare(`INSERT INTO conversations (id, tenant_id, agent_id, title, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'active', datetime('now'), datetime('now'))`)
    .run(id, tenantId, parsed.data.agentId, parsed.data.title ?? '新会话');
  ok(res, { id, agentId: parsed.data.agentId, title: parsed.data.title ?? '新会话', status: 'active' }, '创建成功');
});

conversationsRouter.get('/', (req, res) => {
  const tenantId = requireTenant(req);
  const page = Number(req.query.page ?? 1);
  const pageSize = Math.min(Number(req.query.pageSize ?? 20), 100);
  const agentId = req.query.agentId as string | undefined;
  const where = agentId ? 'tenant_id = ? AND agent_id = ?' : 'tenant_id = ?';
  const params = agentId ? [tenantId, agentId] : [tenantId];
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM conversations WHERE ${where}`).get(...params) as { n: number }).n;
  const list = db.prepare(`SELECT * FROM conversations WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, (page - 1) * pageSize);
  ok(res, { list, total, page, pageSize, hasMore: page * pageSize < total });
});

conversationsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
  if (!conv) return fail(res, 40002, 404, '会话不存在');
  ok(res, conv);
});

conversationsRouter.get('/:id/messages', (req, res) => {
  const tenantId = requireTenant(req);
  const list = db.prepare(`SELECT * FROM messages WHERE conversation_id = ? AND tenant_id = ?
    ORDER BY created_at ASC, rowid ASC`).all(req.params.id, tenantId);
  ok(res, { list, total: list.length, page: 1, pageSize: 100, hasMore: false });
});

/** 流式对话（SSE） */
conversationsRouter.post('/:id/messages', async (req, res) => {
  const parsed = messageSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);

  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?')
    .get(req.params.id, tenantId) as { id: string; agent_id: string } | undefined;
  if (!conv) return fail(res, 40002, 404, '会话不存在');
  const agent = db.prepare('SELECT * FROM agents WHERE id = ? AND tenant_id = ?')
    .get(conv.agent_id, tenantId) as import('../types/index.js').Agent | undefined;
  if (!agent) return fail(res, 40002, 404, 'Agent 不存在');

  // 保存用户消息
  db.prepare(`INSERT INTO messages (id, conversation_id, tenant_id, role, content, status, created_at)
    VALUES (?, ?, ?, 'user', ?, 'done', datetime('now'))`)
    .run(`msg_${nanoid(12)}`, conv.id, tenantId, parsed.data.content);
  db.prepare("UPDATE conversations SET message_count = message_count + 1, updated_at = datetime('now') WHERE id = ?")
    .run(conv.id);

  if (!parsed.data.stream) {
    // 非流式：收集所有事件后一次性返回
    let answer = '';
    let traceId = '';
    let messageId = '';
    const events: StreamEvent[] = [];
    await agentRuntime.run({
      agent, conversationId: conv.id, tenantId,
      userId: req.user?.id ?? null, input: parsed.data.content,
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
      agent, conversationId: conv.id, tenantId,
      userId: req.user?.id ?? null, input: parsed.data.content,
      signal: controller.signal, onEvent: send,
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
