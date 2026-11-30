import { Router } from 'express';
import { db } from '../db/client.js';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { ApiError } from '../types/index.js';
import { traceService } from '../core/trace/TraceService.js';

export const tracesRouter = Router();

function handle(res: import('express').Response, fn: () => unknown) {
  try { ok(res, fn()); }
  catch (err) {
    if (err instanceof ApiError) return fail(res, err.code, err.httpStatus, err.message);
    console.error('[trace]', err);
    fail(res, 50001, 500, err instanceof Error ? err.message : '服务内部错误');
  }
}

tracesRouter.get('/', (req, res) => {
  const tenantId = requireTenant(req);
  const conversationId = req.query.conversationId ? String(req.query.conversationId) : '';
  const limit = Math.min(200, Number(req.query.limit) || 50);
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const where = conversationId ? 'tenant_id = ? AND conversation_id = ?' : 'tenant_id = ?';
  const params = conversationId ? [tenantId, conversationId] : [tenantId];
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM traces WHERE ${where}`).get(...params) as { n: number }).n;
  const list = db.prepare(`SELECT * FROM traces WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  ok(res, { list, total, page: Math.floor(offset / limit) + 1, pageSize: limit, hasMore: offset + list.length < total });
});

// 注意：/metrics 必须在 /:id 之前，否则会被当作 traceId
tracesRouter.get('/metrics', (req, res) => {
  const tenantId = requireTenant(req);
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  handle(res, () => traceService.metrics(tenantId, days));
});

tracesRouter.get('/:id/replay', (req, res) => {
  const tenantId = requireTenant(req);
  handle(res, () => traceService.replay(tenantId, req.params.id));
});

tracesRouter.get('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  handle(res, () => traceService.getDetail(tenantId, req.params.id));
});
