import { Router } from 'express';
import { z } from 'zod';
import { nanoid } from 'nanoid';
import { ok, fail } from '../utils/response.js';
import { requireTenant } from '../middleware/auth.js';
import { McpClient } from '../core/tools/McpClient.js';
import { toolRegistry } from '../core/tools/ToolRegistry.js';
import { governanceRepository } from '../db/repositories/GovernanceRepository.js';

export const mcpRouter = Router();

const createSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
  transport: z.enum(['sse', 'stdio', 'streamable_http']).default('streamable_http'),
});

mcpRouter.get('/servers', (req, res) => {
  const tenantId = requireTenant(req);
  ok(res, governanceRepository.listMcpServers(tenantId));
});

mcpRouter.post('/servers', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);
  const tenantId = requireTenant(req);
  const d = parsed.data;
  const id = `mcp_${nanoid(10)}`;
  governanceRepository.createMcpServer({
    id,
    tenantId,
    name: d.name,
    url: d.url,
    transport: d.transport,
  });
  ok(res, { id, ...d }, 'MCP 服务已添加');
});

mcpRouter.delete('/servers/:id', (req, res) => {
  const tenantId = requireTenant(req);
  const r = governanceRepository.deleteMcpServer(req.params.id, tenantId);
  if (!r) return fail(res, 40002, 404, 'MCP 服务不存在');
  ok(res, { deleted: true });
});

/** 连接 MCP Server 拉取工具并注册 */
mcpRouter.post('/servers/:id/refresh', async (req, res) => {
  const tenantId = requireTenant(req);
  const server = governanceRepository.getMcpServer(req.params.id, tenantId) as
    { id: string; url: string; name: string } | undefined;
  if (!server) return fail(res, 40002, 404, 'MCP 服务不存在');

  const client = new McpClient(server.url);
  const tools = await client.listTools();
  const isMock = tools.some((t) => t.name.startsWith('mcp_'));

  toolRegistry.registerMcpTools(tools.map((t) => ({ ...t, serverUrl: server.url })));
  governanceRepository.updateMcpStatus(
    server.id,
    isMock ? 'error' : 'connected',
    tools.length,
    isMock ? '连接失败，已加载模拟工具' : null,
  );

  ok(
    res,
    { serverId: server.id, toolCount: tools.length, isMock, tools },
    isMock ? '连接失败，已降级为模拟工具' : '工具清单已刷新',
  );
});
