import type { ToolDefinition } from '../llm/LLMClient.js';
import { governanceRepository } from '../../db/repositories/GovernanceRepository.js';

export interface RegisteredTool {
  name: string;
  displayName?: string;
  description: string;
  parameters: Record<string, unknown>;
  source: 'builtin' | 'openapi' | 'mcp' | 'code';
  requireConfirmation?: boolean;
  timeoutMs?: number;
  mcpServerUrl?: string;
  run: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
}

/** 内置工具的真实执行处理器；数据库只存配置，代码存 handler */
const builtinHandlers: Record<
  string,
  (args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
> = {
  query_order: async (args) => {
    const orderId = String(args.order_id);
    return {
      order_id: orderId,
      status: 'shipped',
      amount: 299,
      carrier: '顺丰速运',
      tracking_no: 'SF1234567890',
      eta: '2026-12-02',
    };
  },
  apply_refund: async (args) => ({
    refund_id: `RF${Date.now()}`,
    order_id: String(args.order_id),
    amount: args.amount,
    status: 'submitted',
    eta: '1-3 个工作日',
  }),
  calculate: async (args) => {
    const expr = String(args.expression ?? '');
    if (!/^[\d\s+\-*/().]+$/.test(expr)) throw new Error('表达式包含非法字符');
    const value = Function(`"use strict";return (${expr})`)() as number;
    return { expression: expr, result: value };
  },
};

const builtinDefaults: Omit<RegisteredTool, 'run'>[] = [
  {
    name: 'query_order',
    displayName: '查询订单',
    description: '根据订单号查询订单状态与明细',
    source: 'builtin',
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string', description: '订单号' } },
      required: ['order_id'],
    },
  },
  {
    name: 'apply_refund',
    displayName: '申请退款',
    description: '为指定订单发起退款申请（敏感操作，需人工确认）',
    source: 'builtin',
    requireConfirmation: true,
    parameters: {
      type: 'object',
      properties: {
        order_id: { type: 'string', description: '订单号' },
        amount: { type: 'number', minimum: 0.01, description: '退款金额' },
        reason: { type: 'string', minLength: 2, description: '退款原因' },
      },
      required: ['order_id', 'amount', 'reason'],
    },
  },
  {
    name: 'calculate',
    displayName: '计算器',
    description: '计算数学表达式，如 (299 + 50) * 0.9',
    source: 'builtin',
    parameters: {
      type: 'object',
      properties: { expression: { type: 'string', description: '数学表达式' } },
      required: ['expression'],
    },
  },
];

interface ToolRow {
  id: string;
  name: string;
  display_name: string;
  description: string;
  source: string;
  schema_json: string;
  endpoint: string | null;
  http_method: string;
  auth_config: string;
  timeout_ms: number;
  require_confirmation: number;
  enabled: number;
  mcp_server_url: string | null;
}

/** 通用 HTTP 工具执行器（openapi 类型） */
function makeHttpRunner(
  row: ToolRow,
): (args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown> {
  return async (args, signal) => {
    if (!row.endpoint) throw new Error(`工具 ${row.name} 未配置 endpoint`);
    let url = row.endpoint;
    for (const [key, value] of Object.entries(args)) {
      url = url.replace(new RegExp(`\\{${key}\\}`, 'g'), encodeURIComponent(String(value)));
    }
    const auth = JSON.parse(row.auth_config || '{}') as { type?: string; env?: string };
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth.type === 'bearer' && auth.env) {
      const token = process.env[auth.env];
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    const isGet = row.http_method.toUpperCase() === 'GET';
    const res = await fetch(url, {
      method: row.http_method,
      headers,
      body: isGet ? undefined : JSON.stringify(args),
      signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    return res.json();
  };
}

export class ToolRegistry {
  private tools = new Map<string, RegisteredTool>();

  constructor() {
    this.reload();
  }

  /** 从数据库重新加载：内置默认 + 数据库配置覆盖 + 数据库新增工具 */
  reload(): void {
    this.tools.clear();
    for (const def of builtinDefaults) {
      this.tools.set(def.name, { ...def, run: builtinHandlers[def.name] });
    }
    let rows: ToolRow[] = [];
    try {
      rows = governanceRepository.listEnabledTools();
    } catch {
      /* 表不存在时忽略 */
    }
    for (const row of rows) {
      const handler =
        builtinHandlers[row.name] ??
        (row.source === 'openapi' ? makeHttpRunner(row) : this.makeStubRunner(row));
      this.tools.set(row.name, {
        name: row.name,
        displayName: row.display_name,
        description: row.description,
        source: row.source as RegisteredTool['source'],
        parameters: JSON.parse(row.schema_json || '{}'),
        requireConfirmation: !!row.require_confirmation,
        timeoutMs: row.timeout_ms,
        mcpServerUrl: row.mcp_server_url ?? undefined,
        run: handler,
      });
    }
  }

  private makeStubRunner(row: ToolRow): (args: Record<string, unknown>) => Promise<unknown> {
    return async (args) => ({
      message: `工具 ${row.name} 已调用（来源: ${row.source}）`,
      arguments: args,
      note: '未配置真实执行器，返回模拟结果',
    });
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  schemas(allowedTools?: string[]): ToolDefinition[] {
    const names = allowedTools?.length ? allowedTools : [...this.tools.keys()];
    return names
      .map((name) => this.tools.get(name))
      .filter((t): t is RegisteredTool => !!t)
      .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
  }

  list(): RegisteredTool[] {
    return [...this.tools.values()];
  }

  /** 运行时注册 MCP 工具 */
  registerMcpTools(
    tools: Array<{
      name: string;
      description: string;
      parameters: Record<string, unknown>;
      serverUrl: string;
    }>,
  ): void {
    for (const t of tools) {
      this.tools.set(t.name, {
        name: t.name,
        displayName: t.name,
        description: t.description,
        source: 'mcp',
        parameters: t.parameters,
        mcpServerUrl: t.serverUrl,
        run: async (args) => ({
          message: `MCP 工具 ${t.name} 已调用`,
          server: t.serverUrl,
          arguments: args,
          note: 'MCP 协议桥接为模拟执行，接入真实 Server 后替换',
        }),
      });
    }
  }
}

export const toolRegistry = new ToolRegistry();
