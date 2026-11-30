import { Router } from 'express';
import { z } from 'zod';
import { nanoid } from 'nanoid';
import { db } from '../db/client.js';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { McpClient } from '../core/tools/McpClient.js';
import { toolRegistry } from '../core/tools/ToolRegistry.js';

export const mcpRouter = Router();

const createSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
  transport: z.enum(['sse', 'stdio', 'streamable_http']).default('streamable_http'),
});

mcpRouter.get('/servers', (req, res) => {
  const tenantId = requireTenant(req);
  ok(res, db.prepare('SELECT * FROM mcp_servers WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId));
});

mcpRouter.post('/servers', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);
  const d = parsed.data;
  const id = `mcp_${nanoid(10)}`;
  db.prepare(`INSERT INTO mcp_servers (id, tenant_id, name, url, transport, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'disconnected', datetime('now'), datetime('now'))`)
    .run(id, tenantId, d.name, d.url, d.transport);
  ok(res, { id, ...d }, 'MCP 服务已添加');
});

mcpRouter.delete('/servers/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const r = db.prepare('DELETE FROM mcp_servers WHERE id = ? AND tenant_id = ?').run(req.params.id, tenantId);
  if (!r.changes) return fail(res, 40002, 404, 'MCP 服务不存在');
  ok(res, { deleted: true });
});

/** 连接 MCP Server 拉取工具并注册 */
mcpRouter.post('/servers/:id/refresh', async (req, res) => {
  const tenantId = requireTenant(req);
  const server = db.prepare('SELECT * FROM mcp_servers WHERE id = ? AND tenant_id = ?')
    .get(req.params.id, tenantId) as { id: string; url: string; name: string } | undefined;
  if (!server) return fail(res, 40002, 404, 'MCP 服务不存在');

  const client = new McpClient(server.url);
  const tools = await client.listTools();
  const isMock = tools.some((t) => t.name.startsWith('mcp_'));

  toolRegistry.registerMcpTools(tools.map((t) => ({ ...t, serverUrl: server.url })));
  db.prepare("UPDATE mcp_servers SET status = ?, tool_count = ?, last_error = ?, updated_at = datetime('now') WHERE id = ?")
    .run(isMock ? 'error' : 'connected', tools.length, isMock ? '连接失败，已加载模拟工具' : null, server.id);

  ok(res, { serverId: server.id, toolCount: tools.length, isMock, tools },
    isMock ? '连接失败，已降级为模拟工具' : '工具清单已刷新');
});
