import { Router } from 'express';
import { z } from 'zod';
import { nanoid } from 'nanoid';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { toolRegistry } from '../core/tools/ToolRegistry.js';
import { toolExecutor } from '../core/tools/ToolExecutor.js';
import { validateArgs, ValidationError } from '../core/tools/ToolValidator.js';
import { governanceRepository } from '../db/repositories/GovernanceRepository.js';

export const toolsRouter = Router();

const createSchema = z.object({
  name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, '工具名只能是字母数字下划线，且不以数字开头'),
  displayName: z.string().min(1),
  description: z.string().min(1),
  source: z.enum(['builtin', 'openapi', 'mcp', 'code']).default('openapi'),
  schemaJson: z.record(z.unknown()),
  endpoint: z.string().url().optional(),
  httpMethod: z.string().default('POST'),
  authConfig: z.record(z.unknown()).default({}),
  timeoutMs: z.number().int().positive().default(10000),
  requireConfirmation: z.boolean().default(false),
});

toolsRouter.get('/', (req, res) => {
  const tenantId = requireTenant(req);
  ok(res, governanceRepository.listTools(tenantId));
});

toolsRouter.post('/', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);
  const d = parsed.data;
  if (governanceRepository.findToolByName(tenantId, d.name))
    return fail(res, 40901, 409, '工具名已存在');

  const id = `tool_${nanoid(10)}`;
  governanceRepository.createTool({
    id,
    tenantId,
    name: d.name,
    displayName: d.displayName,
    description: d.description,
    source: d.source,
    schemaJson: JSON.stringify(d.schemaJson),
    endpoint: d.endpoint ?? null,
    httpMethod: d.httpMethod,
    authConfig: JSON.stringify(d.authConfig),
    timeoutMs: d.timeoutMs,
    requireConfirmation: d.requireConfirmation ? 1 : 0,
  });
  toolRegistry.reload();
  ok(res, { id, name: d.name }, '工具已注册');
});

toolsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const tool = governanceRepository.getTool(req.params.id, tenantId);
  if (!tool) return fail(res, 40002, 404, '工具不存在');
  ok(res, tool);
});

toolsRouter.patch('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const tool = governanceRepository.getTool(req.params.id, tenantId);
  if (!tool) return fail(res, 40002, 404, '工具不存在');
  const map: Record<string, string> = {
    displayName: 'display_name',
    description: 'description',
    endpoint: 'endpoint',
    httpMethod: 'http_method',
    timeoutMs: 'timeout_ms',
  };
  const fields: Record<string, unknown> = {};
  for (const [key, col] of Object.entries(map)) {
    if (req.body[key] !== undefined) fields[col] = req.body[key];
  }
  if (req.body.requireConfirmation !== undefined)
    fields.require_confirmation = req.body.requireConfirmation ? 1 : 0;
  if (req.body.schemaJson !== undefined) fields.schema_json = JSON.stringify(req.body.schemaJson);
  if (req.body.enabled !== undefined) fields.enabled = req.body.enabled ? 1 : 0;
  if (Object.keys(fields).length) {
    governanceRepository.updateTool(req.params.id, fields);
    toolRegistry.reload();
  }
  ok(res, governanceRepository.getTool(req.params.id, tenantId), '更新成功');
});

toolsRouter.delete('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const r = governanceRepository.deleteTool(req.params.id, tenantId);
  if (!r) return fail(res, 40002, 404, '工具不存在');
  toolRegistry.reload();
  ok(res, { deleted: true });
});

/** 工具调试台：用样例参数试跑（敏感工具走真实确认流程） */
toolsRouter.post('/:id/test', async (req, res) => {
  const tenantId = requireTenant(req);
  const tool = governanceRepository.getTool(req.params.id, tenantId) as
    { name: string; schema_json: string; require_confirmation: number } | undefined;
  if (!tool) return fail(res, 40002, 404, '工具不存在');

  const args = (req.body.arguments ?? {}) as Record<string, unknown>;
  const registered = toolRegistry.get(tool.name);
  if (!registered) return fail(res, 40002, 404, '工具执行器未加载');

  // 先做参数校验（校验失败直接返回，不写执行记录）
  try {
    validateArgs(args, registered.parameters as never);
  } catch (err) {
    return fail(res, 40001, 400, err instanceof ValidationError ? err.message : String(err));
  }

  // 敏感工具在调试台直接执行（测试场景跳过确认，通过 executeStatus 标注）
  const result = await toolExecutor.execute(tool.name, args, {
    tenantId,
    conversationId: `test_${nanoid(8)}`,
    traceId: `tr_test_${nanoid(8)}`,
    userId: req.user?.id ?? null,
    allowedTools: [],
    signal: new AbortController().signal,
    onEvent: (e) => {
      if (e.type === 'review_required') console.log('[tools:test] review required', e.reviewId);
    },
  });
  ok(res, result);
});

toolsRouter.get('/:id/executions', (req, res) => {
  const tenantId = requireTenant(req);
  const tool = governanceRepository.getTool(req.params.id, tenantId) as
    { name: string } | undefined;
  if (!tool) return fail(res, 40002, 404, '工具不存在');
  const list = governanceRepository.listToolExecutions(tenantId, tool.name, 50);
  ok(res, { list, total: list.length, page: 1, pageSize: 50, hasMore: false });
});

/** 全局工具执行记录 */
toolsRouter.get('/executions/all', (req, res) => {
  const tenantId = requireTenant(req);
  const list = governanceRepository.listToolExecutions(tenantId, undefined, 100);
  ok(res, { list, total: list.length, page: 1, pageSize: 100, hasMore: false });
});
