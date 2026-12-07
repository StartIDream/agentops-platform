import { Router } from 'express';
import { z } from 'zod';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { config } from '../config/index.js';
import { agentRepository } from '../db/repositories/AgentRepository.js';

export const agentsRouter = Router();

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  mode: z.enum(['react', 'plan_execute', 'workflow']).default('react'),
  modelProvider: z.string().default('openai'),
  modelName: z.string().default(config.defaultModel),
  temperature: z.number().min(0).max(2).default(0.3),
  maxTokens: z.number().int().positive().default(4096),
  systemPrompt: z.string().default(''),
});

const updateSchema = createSchema
  .partial()
  .extend({ status: z.enum(['draft', 'published', 'archived']).optional() });

agentsRouter.get('/', (req, res) => {
  const tenantId = requireTenant(req);
  ok(res, agentRepository.list(tenantId));
});

agentsRouter.post('/', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);
  const d = parsed.data;
  const id = `ag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  agentRepository.createWithInitialVersion(
    {
      id,
      tenantId,
      name: d.name,
      description: d.description ?? null,
      mode: d.mode,
      modelProvider: d.modelProvider,
      modelName: d.modelName,
      temperature: d.temperature,
      maxTokens: d.maxTokens,
      systemPrompt: d.systemPrompt,
    },
    `av_${Date.now().toString(36)}`,
  );

  ok(res, agentRepository.get(id), '创建成功');
});

agentsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const agent = agentRepository.getForTenant(req.params.id, tenantId);
  if (!agent) return fail(res, 40002, 404, 'Agent 不存在');
  const versions = agentRepository.listVersions(req.params.id);
  ok(res, { ...agent, versions });
});

agentsRouter.patch('/:id', (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误');
  const tenantId = requireTenant(req);
  if (!agentRepository.exists(req.params.id, tenantId)) {
    return fail(res, 40002, 404, 'Agent 不存在');
  }

  const d = parsed.data;
  const fields: Record<string, unknown> = {};
  const map: Record<string, string> = {
    name: 'name',
    description: 'description',
    mode: 'mode',
    modelProvider: 'model_provider',
    modelName: 'model_name',
    temperature: 'temperature',
    maxTokens: 'max_tokens',
    systemPrompt: 'system_prompt',
    status: 'status',
  };
  for (const [key, col] of Object.entries(map)) {
    if (d[key as keyof typeof d] !== undefined) fields[col] = d[key as keyof typeof d];
  }
  if (Object.keys(fields).length) agentRepository.update(req.params.id, tenantId, fields);

  ok(res, agentRepository.get(req.params.id), '更新成功');
});

agentsRouter.delete('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  if (agentRepository.remove(req.params.id, tenantId) === 0) {
    return fail(res, 40002, 404, 'Agent 不存在');
  }
  ok(res, { deleted: true });
});

agentsRouter.get('/:id/versions', (req, res) => {
  ok(res, agentRepository.listVersions(req.params.id));
});

agentsRouter.post('/:id/versions/:vid/publish', (req, res) => {
  const tenantId = requireTenant(req);
  const version = agentRepository.getVersion(req.params.id, req.params.vid);
  if (!version || !agentRepository.exists(req.params.id, tenantId)) {
    return fail(res, 40002, 404, '版本不存在');
  }

  agentRepository.publishVersion(req.params.id, req.params.vid);
  ok(res, { versionId: req.params.vid, isActive: true }, '发布成功');
});
