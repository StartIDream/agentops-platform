import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/client.js';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { config } from '../config/index.js';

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

const updateSchema = createSchema.partial().extend({ status: z.enum(['draft', 'published', 'archived']).optional() });

agentsRouter.get('/', (req, res) => {
  const tenantId = requireTenant(req);
  const list = db.prepare('SELECT * FROM agents WHERE tenant_id = ? ORDER BY updated_at DESC').all(tenantId);
  ok(res, list);
});

agentsRouter.post('/', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);
  const d = parsed.data;
  const id = `ag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  db.transaction(() => {
    db.prepare(`INSERT INTO agents (id, tenant_id, name, description, mode, model_provider, model_name,
      temperature, max_tokens, system_prompt, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', datetime('now'), datetime('now'))`)
      .run(id, tenantId, d.name, d.description ?? null, d.mode, d.modelProvider, d.modelName,
        d.temperature, d.maxTokens, d.systemPrompt);
    db.prepare(`INSERT INTO agent_versions (id, agent_id, tenant_id, version_no, system_prompt, is_active, created_at)
      VALUES (?, ?, ?, 1, ?, 1, datetime('now'))`)
      .run(`av_${Date.now().toString(36)}`, id, tenantId, d.systemPrompt);
  })();

  const agent = db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
  ok(res, agent, '创建成功');
});

agentsRouter.get('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const agent = db.prepare('SELECT * FROM agents WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
  if (!agent) return fail(res, 40002, 404, 'Agent 不存在');
  const versions = db.prepare('SELECT * FROM agent_versions WHERE agent_id = ? ORDER BY version_no DESC').all(req.params.id);
  ok(res, { ...(agent as object), versions });
});

agentsRouter.patch('/:id', (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误');
  const tenantId = requireTenant(req);
  const existing = db.prepare('SELECT id FROM agents WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
  if (!existing) return fail(res, 40002, 404, 'Agent 不存在');

  const d = parsed.data;
  const fields: string[] = [];
  const values: unknown[] = [];
  const map: Record<string, string> = {
    name: 'name', description: 'description', mode: 'mode',
    modelProvider: 'model_provider', modelName: 'model_name',
    temperature: 'temperature', maxTokens: 'max_tokens',
    systemPrompt: 'system_prompt', status: 'status',
  };
  for (const [key, col] of Object.entries(map)) {
    if (d[key as keyof typeof d] !== undefined) {
      fields.push(`${col} = ?`);
      values.push(d[key as keyof typeof d]);
    }
  }
  if (fields.length) {
    fields.push("updated_at = datetime('now')");
    values.push(req.params.id);
    db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }
  ok(res, db.prepare('SELECT * FROM agents WHERE id = ?').get(req.params.id), '更新成功');
});

agentsRouter.delete('/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const result = db.prepare('DELETE FROM agents WHERE id = ? AND tenant_id = ?').run(req.params.id, tenantId);
  if (result.changes === 0) return fail(res, 40002, 404, 'Agent 不存在');
  ok(res, { deleted: true });
});

agentsRouter.get('/:id/versions', (req, res) => {
  const list = db.prepare('SELECT * FROM agent_versions WHERE agent_id = ? ORDER BY version_no DESC').all(req.params.id);
  ok(res, list);
});

agentsRouter.post('/:id/versions/:vid/publish', (req, res) => {
  const tenantId = requireTenant(req);
  const version = db.prepare(`SELECT v.* FROM agent_versions v JOIN agents a ON a.id = v.agent_id
    WHERE v.id = ? AND v.agent_id = ? AND a.tenant_id = ?`).get(req.params.vid, req.params.id, tenantId);
  if (!version) return fail(res, 40002, 404, '版本不存在');

  db.transaction(() => {
    db.prepare('UPDATE agent_versions SET is_active = 0 WHERE agent_id = ?').run(req.params.id);
    db.prepare("UPDATE agent_versions SET is_active = 1, published_at = datetime('now') WHERE id = ?").run(req.params.vid);
    db.prepare("UPDATE agents SET status = 'published', updated_at = datetime('now') WHERE id = ?").run(req.params.id);
  })();
  ok(res, { versionId: req.params.vid, isActive: true }, '发布成功');
});
