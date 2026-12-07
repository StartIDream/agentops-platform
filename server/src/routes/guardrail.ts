import { Router } from 'express';
import { z } from 'zod';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import {
  guardrailService,
  resolveGuardrailConfig,
  type GuardrailEventType,
  type GuardrailAction,
  type GuardrailSeverity,
} from '../core/guardrail/GuardrailService.js';
import { agentRepository } from '../db/repositories/AgentRepository.js';
import { governanceRepository } from '../db/repositories/GovernanceRepository.js';

export const guardrailRouter = Router();

const testSchema = z.object({
  text: z.string().min(1).max(8000),
  stage: z.enum(['input', 'output']).default('input'),
  config: z.unknown().optional(),
});

/** 安全事件列表：支持类型 / 严重度 / 动作 / 时间窗筛选 */
guardrailRouter.get('/events', (req, res) => {
  const tenantId = requireTenant(req);
  const where = ['tenant_id = ?'];
  const params: unknown[] = [tenantId];

  const eventType = req.query.eventType as GuardrailEventType | undefined;
  const severity = req.query.severity as GuardrailSeverity | undefined;
  const action = req.query.action as GuardrailAction | undefined;
  const from = req.query.from as string | undefined;
  const to = req.query.to as string | undefined;

  if (eventType) {
    where.push('event_type = ?');
    params.push(eventType);
  }
  if (severity) {
    where.push('severity = ?');
    params.push(severity);
  }
  if (action) {
    where.push('action = ?');
    params.push(action);
  }
  if (from) {
    where.push('created_at >= ?');
    params.push(from);
  }
  if (to) {
    where.push('created_at <= ?');
    params.push(to);
  }

  const page = Math.max(1, Number(req.query.page ?? 1));
  const pageSize = Math.min(Math.max(1, Number(req.query.pageSize ?? 50)), 200);
  const sqlWhere = where.join(' AND ');
  const total = governanceRepository.countGuardrailEvents(sqlWhere, params);
  const rows = governanceRepository.listGuardrailEvents(
    sqlWhere,
    params,
    pageSize,
    (page - 1) * pageSize,
  ) as Array<Record<string, unknown>>;

  // detail 中记录了 stage，展开到顶层方便前端展示
  const list = rows.map((row) => {
    let detail: Record<string, unknown> = {};
    try {
      detail = JSON.parse(String(row.detail ?? '{}'));
    } catch {
      /* 忽略坏数据 */
    }
    return { ...row, stage: detail.stage ?? 'input' };
  });
  ok(res, { list, total, page, pageSize, hasMore: page * pageSize < total });
});

/** 安全事件统计：按类型 / 动作 / 严重度 / 近 7 天趋势聚合 */
guardrailRouter.get('/stats', (req, res) => {
  const tenantId = requireTenant(req);
  const where = 'tenant_id = ?';
  const countBy = (column: 'event_type' | 'severity' | 'action'): Record<string, number> => {
    const rows = governanceRepository.groupGuardrailEvents(column, where, [tenantId]) as Array<{
      key: string;
      n: number;
    }>;
    return Object.fromEntries(rows.map((r) => [r.key, r.n]));
  };
  const total = governanceRepository.countGuardrailEvents(where, [tenantId]);

  ok(res, {
    total,
    blocked: countBy('action').blocked ?? 0,
    byType: countBy('event_type'),
    byAction: countBy('action'),
    bySeverity: countBy('severity'),
    daily: governanceRepository.guardrailDaily(tenantId),
  });
});

/** 规则测试台：直接对文本跑一遍护栏，命中事件同样落库供审计 */
guardrailRouter.post('/test', async (req, res) => {
  const parsed = testSchema.safeParse(req.body ?? {});
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);
  const { text, stage } = parsed.data;
  const config =
    parsed.data.config &&
    typeof parsed.data.config === 'object' &&
    !Array.isArray(parsed.data.config)
      ? (parsed.data.config as Record<string, unknown>)
      : undefined;
  const result = await guardrailService.check({
    tenantId,
    text,
    stage,
    config,
    userId: req.user?.id ?? null,
  });
  ok(res, result);
});

/** 读取 Agent 护栏配置 */
guardrailRouter.get('/agents/:id/config', (req, res) => {
  const tenantId = requireTenant(req);
  const agent = agentRepository.getForTenant(req.params.id, tenantId);
  if (!agent) return fail(res, 40002, 404, 'Agent 不存在');
  ok(res, {
    agentId: agent.id,
    agentName: agent.name,
    config: resolveGuardrailConfig(agent.guardrail_config),
  });
});

/** 保存 Agent 护栏配置（与默认配置合并后写回，避免缺字段） */
guardrailRouter.patch('/agents/:id/config', (req, res) => {
  const tenantId = requireTenant(req);
  const body = req.body as { config?: unknown } | undefined;
  if (!body?.config || typeof body.config !== 'object' || Array.isArray(body.config)) {
    return fail(res, 40001, 400, '参数错误：config 必须是对象');
  }
  if (!agentRepository.exists(req.params.id, tenantId)) {
    return fail(res, 40002, 404, 'Agent 不存在');
  }
  const merged = resolveGuardrailConfig(JSON.stringify(body.config));
  agentRepository.updateGuardrailConfig(req.params.id, tenantId, JSON.stringify(merged));
  ok(res, { config: merged }, '护栏配置已保存');
});
