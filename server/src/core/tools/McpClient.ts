/**
 * MCP 客户端（简化版）：通过 JSON-RPC 与 MCP Server 通信。
 * 支持 tools/list 拉取工具清单并注册到 ToolRegistry。
 * 无真实 Server 时优雅降级为模拟工具，保证演示可跑。
 */
export interface McpTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export class McpClient {
  constructor(
    private url: string,
    private timeoutMs = 5000,
  ) {}

  /** 连接并拉取工具列表 */
  async listTools(): Promise<McpTool[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`MCP 响应 ${res.status}`);
      const text = await res.text();
      // SSE 格式：取第一个 data: 行
      const jsonLine =
        text
          .split('\n')
          .find((l) => l.startsWith('data:'))
          ?.slice(5)
          .trim() ?? text;
      const body = JSON.parse(jsonLine) as {
        result?: {
          tools?: Array<{
            name: string;
            description?: string;
            inputSchema?: Record<string, unknown>;
          }>;
        };
      };
      return (body.result?.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description ?? t.name,
        parameters: t.inputSchema ?? { type: 'object', properties: {} },
      }));
    } catch {
      // 降级：返回两个模拟 MCP 工具，保证无 Server 也能演示
      return [
        {
          name: 'mcp_get_weather',
          description: '[模拟MCP] 查询城市天气',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string' } },
            required: ['city'],
          },
        },
        {
          name: 'mcp_search_web',
          description: '[模拟MCP] 联网搜索',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
      ];
    } finally {
      clearTimeout(timer);
    }
  }
}
