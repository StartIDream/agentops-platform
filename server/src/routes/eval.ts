import { Router } from 'express';
import { z } from 'zod';
import { requireTenant } from '../middleware/auth.js';
import { ApiError } from '../types/index.js';
import { fail, ok } from '../utils/response.js';
import { evalService } from '../core/eval/EvalService.js';

export const evalRouter = Router();

function send(res: import('express').Response, fn: () => unknown, message?: string) {
  try {
    ok(res, fn(), message);
  } catch (err) {
    if (err instanceof ApiError) return fail(res, err.code, err.httpStatus, err.message);
    console.error('[eval]', err);
    fail(res, 50001, 500, err instanceof Error ? err.message : '服务内部错误');
  }
}

async function sendAsync(
  res: import('express').Response,
  fn: () => Promise<unknown>,
  message?: string,
) {
  try {
    ok(res, await fn(), message);
  } catch (err) {
    if (err instanceof ApiError) return fail(res, err.code, err.httpStatus, err.message);
    console.error('[eval]', err);
    fail(res, 50001, 500, err instanceof Error ? err.message : '服务内部错误');
  }
}

// ---------- 数据集 ----------
evalRouter.get('/datasets', (req, res) =>
  send(res, () => evalService.listDatasets(requireTenant(req))),
);

const createDsSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().optional(),
  agentId: z.string().optional(),
  seed: z.boolean().optional(),
});

evalRouter.post('/datasets', (req, res) => {
  const parsed = createDsSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  return send(
    res,
    () => evalService.createDataset(requireTenant(req), parsed.data, req.user?.id ?? null),
    '评测集已创建',
  );
});

evalRouter.delete('/datasets/:id', (req, res) =>
  send(res, () => evalService.deleteDataset(requireTenant(req), req.params.id), '评测集已删除'),
);

// ---------- 用例 ----------
evalRouter.get('/datasets/:id/cases', (req, res) =>
  send(res, () => evalService.listCases(requireTenant(req), req.params.id)),
);

const caseSchema = z.object({
  inputText: z.string().min(1),
  expectedOutput: z.string().optional(),
  expectedToolCalls: z.array(z.string()).optional(),
  expectedCitations: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
});

evalRouter.post('/datasets/:id/cases', (req, res) => {
  const parsed = caseSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  return send(
    res,
    () => evalService.addCase(requireTenant(req), req.params.id, parsed.data),
    '用例已添加',
  );
});

evalRouter.delete('/cases/:id', (req, res) =>
  send(res, () => evalService.deleteCase(requireTenant(req), req.params.id), '用例已删除'),
);

// ---------- 运行 ----------
const runSchema = z.object({
  agentId: z.string().min(1),
  name: z.string().optional(),
  passThreshold: z.number().min(0).max(1).optional(),
});

evalRouter.post('/datasets/:id/run', (req, res) => {
  const parsed = runSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  return sendAsync(
    res,
    () =>
      evalService.run(requireTenant(req), req.params.id, parsed.data.agentId, {
        ...parsed.data,
        userId: req.user?.id ?? null,
      }),
    '评测完成',
  );
});

evalRouter.get('/runs', (req, res) =>
  send(res, () =>
    evalService.listRuns(
      requireTenant(req),
      req.query.datasetId ? String(req.query.datasetId) : undefined,
    ),
  ),
);

evalRouter.get('/runs/:id', (req, res) =>
  send(res, () => evalService.getRun(requireTenant(req), req.params.id)),
);

evalRouter.get('/runs/:id/results', (req, res) =>
  send(res, () => evalService.getResults(requireTenant(req), req.params.id)),
);

evalRouter.get('/runs/:id/report', (req, res) => {
  try {
    const report = evalService.exportReport(requireTenant(req), req.params.id);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.send(report);
  } catch (err) {
    if (err instanceof ApiError) return fail(res, err.code, err.httpStatus, err.message);
    fail(res, 50001, 500, err instanceof Error ? err.message : '服务内部错误');
  }
});

evalRouter.post('/compare', (req, res) => {
  const parsed = z.object({ runA: z.string(), runB: z.string() }).safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：runA / runB 必填');
  return send(res, () =>
    evalService.compare(requireTenant(req), parsed.data.runA, parsed.data.runB),
  );
});
