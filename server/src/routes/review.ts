import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { db } from '../db/client.js';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { reviewService } from '../core/review/ReviewService.js';

export const reviewRouter = Router();

const decideSchema = z.object({ note: z.string().optional() });

reviewRouter.get('/queue', (req, res) => {
  const tenantId = requireTenant(req);
  const status = (req.query.status as string) ?? 'pending';
  ok(res, reviewService.list(tenantId, status));
});

reviewRouter.get('/queue/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const record = reviewService.get(req.params.id, tenantId);
  if (!record) return fail(res, 40002, 404, '审批记录不存在');
  ok(res, record);
});

function decide(req: Request, res: Response, decision: 'approved' | 'rejected') {
  const tenantId = requireTenant(req);
  const parsed = decideSchema.safeParse(req.body ?? {});
  const note = parsed.success ? parsed.data.note : undefined;
  const record = reviewService.get(req.params.id, tenantId);
  if (!record) return fail(res, 40002, 404, '审批记录不存在');
  if (record.status !== 'pending') return fail(res, 40901, 409, '该审批已处理');
  const oked = reviewService.decide(req.params.id, decision, req.user?.id, note);
  if (!oked) return fail(res, 40901, 409, '审批处理失败');
  ok(res, { reviewId: req.params.id, status: decision }, decision === 'approved' ? '已批准' : '已拒绝');
}

reviewRouter.post('/queue/:id/approve', (req, res) => decide(req, res, 'approved'));
reviewRouter.post('/queue/:id/reject', (req, res) => decide(req, res, 'rejected'));

reviewRouter.get('/audit', (req, res) => {
  const tenantId = requireTenant(req);
  const list = db.prepare('SELECT * FROM guardrail_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100').all(tenantId);
  ok(res, { list, total: list.length, page: 1, pageSize: 100, hasMore: false });
});
