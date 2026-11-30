import { Router } from 'express';
import { z } from 'zod';
import { nanoid } from 'nanoid';
import { requireTenant } from '../middleware/auth.js';
import { db } from '../db/client.js';
import { ApiError } from '../types/index.js';
import { fail, ok } from '../utils/response.js';
import { ragService } from '../core/rag/RagService.js';
import { bm25Index } from '../core/rag/BM25Index.js';

export const ragRouter = Router();

/** 统一捕获 RagService 抛出的 ApiError */
async function send<T>(res: import('express').Response, fn: () => Promise<T> | T, message?: string) {
  try {
    const result = await fn();
    if (result && typeof result === 'object' && 'apiError' in result) {
      const e = (result as { apiError: ApiError }).apiError;
      return fail(res, e.code, e.httpStatus, e.message);
    }
    ok(res, result, message);
  } catch (err) {
    console.error('[rag]', err);
    fail(res, 50001, 500, err instanceof Error ? err.message : '服务内部错误');
  }
}

// ---------- Agent 的 RAG / 工具配置 ----------
ragRouter.get('/agents/:id/config', (req, res) => {
  const tenantId = requireTenant(req);
  const version = db.prepare(`SELECT tools_config, rag_config FROM agent_versions
    WHERE agent_id = ? AND tenant_id = ? AND is_active = 1`).get(req.params.id, tenantId) as
    | { tools_config: string; rag_config: string } | undefined;
  ok(res, {
    toolsConfig: parseJson(version?.tools_config, []),
    ragConfig: parseJson(version?.rag_config, {}),
  });
});

// 工具函数：安全解析 JSON（避免坏配置导致接口 500）
function parseJson(value: string | undefined, fallback: unknown): unknown {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

const configSchema = z.object({
  toolsConfig: z.array(z.union([z.string(), z.record(z.unknown())])).optional(),
  ragConfig: z.object({
    enabled: z.boolean().optional(),
    knowledgeBaseIds: z.array(z.string()).optional(),
    topK: z.number().int().min(1).max(20).optional(),
    threshold: z.number().min(0).max(1).optional(),
  }).optional(),
});

ragRouter.patch('/agents/:id/config', (req, res) => {
  const parsed = configSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);
  let version = db.prepare(`SELECT id, tools_config, rag_config FROM agent_versions
    WHERE agent_id = ? AND tenant_id = ? AND is_active = 1`).get(req.params.id, tenantId) as
    | { id: string; tools_config: string; rag_config: string } | undefined;

  // 种子 Agent 可能没有版本记录，配置时自动补一个活跃版本（同时让 D5 白名单可写入）
  if (!version) {
    const agent = db.prepare('SELECT system_prompt FROM agents WHERE id = ? AND tenant_id = ?')
      .get(req.params.id, tenantId) as { system_prompt: string } | undefined;
    if (!agent) return fail(res, 40401, 404, 'Agent 不存在');
    const max = db.prepare('SELECT MAX(version_no) AS n FROM agent_versions WHERE agent_id = ?')
      .get(req.params.id) as { n: number | null };
    const versionId = `av_${nanoid(10)}`;
    db.prepare(`INSERT INTO agent_versions
      (id, agent_id, tenant_id, version_no, system_prompt, tools_config, rag_config, is_active, created_at, published_at)
      VALUES (?, ?, ?, ?, ?, '[]', '{}', 1, datetime('now'), datetime('now'))`)
      .run(versionId, req.params.id, tenantId, (max.n ?? 0) + 1, agent.system_prompt);
    version = { id: versionId, tools_config: '[]', rag_config: '{}' };
  }

  const tools = parsed.data.toolsConfig !== undefined
    ? JSON.stringify(parsed.data.toolsConfig) : version.tools_config;
  let rag = parseJson(version.rag_config, {}) as Record<string, unknown>;
  if (parsed.data.ragConfig) rag = { ...rag, ...parsed.data.ragConfig };
  db.prepare('UPDATE agent_versions SET tools_config = ?, rag_config = ? WHERE id = ?')
    .run(tools, JSON.stringify(rag), version.id);
  ok(res, { toolsConfig: parseJson(tools, []), ragConfig: rag }, '配置已更新');
});

// ---------- 知识库 ----------
ragRouter.get('/knowledge-bases', (req, res) =>
  send(res, () => ragService.listKnowledgeBases(requireTenant(req))));

const createKbSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().optional(),
  chunkSize: z.number().int().min(80).max(4000).optional(),
  chunkOverlap: z.number().int().min(0).max(1000).optional(),
  topK: z.number().int().min(1).max(20).optional(),
  similarityThreshold: z.number().min(0).max(1).optional(),
  rerankEnabled: z.boolean().optional(),
});

ragRouter.post('/knowledge-bases', (req, res) => {
  const parsed = createKbSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  return send(res, () => ragService.createKnowledgeBase(requireTenant(req), parsed.data), '知识库已创建');
});

ragRouter.patch('/knowledge-bases/:id', (req, res) =>
  send(res, () => ragService.updateKnowledgeBase(requireTenant(req), req.params.id, req.body), '配置已更新'));

ragRouter.delete('/knowledge-bases/:id', (req, res) =>
  send(res, () => ragService.deleteKnowledgeBase(requireTenant(req), req.params.id), '知识库已删除'));

// ---------- 文档 ----------
ragRouter.get('/knowledge-bases/:id/documents', (req, res) =>
  send(res, () => ragService.listDocuments(requireTenant(req), req.params.id)));

const uploadSchema = z.object({
  name: z.string().min(1),
  base64: z.string().min(1),
  mimeType: z.string().optional(),
});

ragRouter.post('/knowledge-bases/:id/documents', (req, res) => {
  const parsed = uploadSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  return send(res, async () => {
    const tenantId = requireTenant(req);
    const userId = req.user?.id ?? null;
    const doc = await ragService.uploadDocument(tenantId, req.params.id, parsed.data, userId);
    return doc;
  }, '文档已上传并完成索引');
});

ragRouter.post('/documents/:id/reindex', (req, res) =>
  send(res, () => ragService.reindexDocument(requireTenant(req), req.params.id), '文档已重新索引'));

ragRouter.delete('/documents/:id', (req, res) =>
  send(res, () => ragService.deleteDocument(requireTenant(req), req.params.id), '文档已删除'));

ragRouter.get('/knowledge-bases/:id/chunks', (req, res) =>
  send(res, () => ragService.listChunks(requireTenant(req), req.params.id,
    req.query.documentId ? String(req.query.documentId) : undefined)));

// ---------- 检索测试 ----------
const searchSchema = z.object({
  query: z.string().min(1),
  topK: z.number().int().min(1).max(20).optional(),
  threshold: z.number().min(0).max(1).optional(),
  rerank: z.boolean().optional(),
});

ragRouter.post('/knowledge-bases/:id/search', (req, res) => {
  const parsed = searchSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  return send(res, () => ragService.search(requireTenant(req), req.params.id, parsed.data.query, {
    topK: parsed.data.topK, threshold: parsed.data.threshold, rerank: parsed.data.rerank,
  }));
});

ragRouter.get('/knowledge-bases/:id/stats', (req, res) =>
  send(res, () => ({ bm25: bm25Index.stats(req.params.id), embedding: ragService.listChunks(requireTenant(req), req.params.id).length })));
