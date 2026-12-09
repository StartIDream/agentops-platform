/**
 * 演示模式请求拦截层
 * ------------------------------------------------------------------
 * 仅在 `VITE_DEMO_MODE=1` 时由 main.tsx 装载。做法是替换 window.fetch：
 *   - `/api/v1/*` 请求按 path + method 命中演示数据，返回结构一致的成功响应
 *   - 对话接口返回 ReadableStream，逐条推送 SSE 事件，复刻真实流式体验
 *   - 其余请求（静态资源、外链）直接交回原生 fetch
 *
 * 目的是让 GitHub Pages 这类纯静态托管也能完整演示界面与交互，
 * 不替代真实后端；真实运行请按 README 启动 server。
 */
import {
  agent, agents, buildReplaySteps, buildRetrieveResult, buildTraceDetail, buildTraceMetrics, chunks, conversations,
  demoGuardrailCheck, documents, evalCases, evalCompare, evalDatasets, evalResults, evalRuns,
  guardrailConfig, guardrailEvents, guardrailStats, knowledgeBases, mcpServers,
  messagesByConversation, promptExperiments, promptTemplates, promptVersions, ragConfig, reviews,
  toolExecutions, tools, traces, type MessageRowLike,
} from './dataset';

const LATENCY = Number(import.meta.env.VITE_DEMO_SPEED ?? 1);

/** 演示模式下的可变状态（刷新页面即重置） */
const store = {
  conversations: conversations.map((c) => ({ ...c })),
  messages: Object.fromEntries(
    Object.entries(messagesByConversation).map(([k, v]) => [k, v.map((m) => ({ ...m }))]),
  ) as Record<string, MessageRowLike[]>,
  traces: [...traces],
  guardrailConfig: structuredClone(guardrailConfig),
  guardrailEvents: [...guardrailEvents],
  ragConfig: structuredClone(ragConfig),
  reviews: [...reviews],
  mcpServers: [...mcpServers],
  // 工具与执行记录需要支持演示模式下的增删改，必须持有可写副本；
  // 直接返回 dataset 常量会导致 PATCH 后再次 GET 仍是旧值（开关回弹）。
  tools: tools.map((t) => ({ ...t })),
  toolExecutions: toolExecutions.map((e) => ({ ...e })),
  promptTemplates: promptTemplates.map((t) => ({ ...t })),
  promptVersions: promptVersions.map((v) => ({ ...v })),
  promptExperiments: promptExperiments.map((e) => ({ ...e })),
};

const seq = (() => {
  let n = 100;
  return () => ++n;
})();

function ok<T>(data: T): Response {
  return new Response(
    JSON.stringify({ code: 0, message: 'ok', data, requestId: `demo_${seq()}`, timestamp: new Date().toISOString() }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/* --------------------------------------------------------- SSE 脚本编排 */

interface SseStep { event: string; data: Record<string, unknown> }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function splitTokens(text: string): string[] {
  // 中文按 1-2 字切、英文按词切，模拟流式 token 节奏
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/[\u4e00-\u9fa5]/.test(ch)) {
      const take = Math.random() > 0.6 ? 2 : 1;
      out.push(text.slice(i, i + take));
      i += take;
    } else {
      const m = text.slice(i).match(/^[A-Za-z0-9_.\-*#¥$]+|\s+|^./);
      out.push(m ? m[0] : ch);
      i += m ? m[0].length : 1;
    }
  }
  return out;
}

interface ReplyPlan {
  thinking: string[];
  tool?: { name: string; args: Record<string, unknown>; result: unknown };
  citations?: Array<{ chunkId: string; docName: string; snippet: string; score: number }>;
  answer: string;
  blocked?: { message: string };
  sanitized?: { message: string; ruleName: string; eventType: string; severity: string };
}

function planReply(rawInput: string, sanitizedInput: string): ReplyPlan {
  const text = sanitizedInput;

  const guard = demoGuardrailCheck(rawInput, 'input');
  if (!guard.allowed) {
    const hit = guard.matches.find((m) => m.action === 'blocked')!;
    return {
      thinking: [],
      answer: '',
      blocked: { message: hit.message },
    };
  }

  const sanitized = guard.matches.find((m) => m.action === 'sanitized');
  const tail = sanitized
    ? {
        sanitized: {
          message: sanitized.message,
          ruleName: sanitized.ruleName,
          eventType: sanitized.eventType,
          severity: sanitized.severity,
        },
      }
    : {};

  // 1) 退款「操作」：含明确动作动词
  if (/退掉|帮我退|申请退款|我要退|办理退款|退货/.test(text)) {
    return {
      ...tail,
      thinking: [
        '用户希望发起退款，属于写操作，需要先核实订单状态。',
        '按工具策略，apply_refund 需要人工确认，这里演示自动通过后执行。',
      ],
      tool: {
        name: 'apply_refund',
        args: { order_id: '202411001', reason: '不想要了' },
        result: { refund_id: 'RF20261130001', order_id: '202411001', amount: 399, status: 'reviewing', eta_days: '1-3' },
      },
      answer:
        '已为你提交退款申请：退款单号 **RF20261130001**，金额 ¥399.00，当前状态「审核中」。\n\n审核通过后款项原路退回，预计 **1-3 个工作日**到账，进度会通过站内信通知你。',
    };
  }

  // 2) 订单 / 物流
  if (/订单|物流|快递|到哪|发货|单号/.test(text) || /\d{9,}/.test(text)) {
    const orderId = text.match(/\d{9,}/)?.[0] ?? '202411001';
    return {
      ...tail,
      thinking: [
        '用户询问订单物流，必须调用 query_order 获取真实状态，不能凭空编造。',
        '工具返回后在回答中保留承运商与预计送达时间。',
      ],
      tool: {
        name: 'query_order',
        args: { order_id: orderId },
        result: {
          order_id: orderId, status: 'shipped', carrier: '顺丰速运',
          tracking_no: 'SF1234567890123', current_node: '杭州转运中心',
          shipped_at: '2026-11-29 14:20', estimated_arrival: '2026-12-01',
          items: [{ sku: 'SKU-8801', name: '无线降噪耳机', qty: 1 }],
        },
      },
      answer: `我帮你查到了：订单 **${orderId}** 已于 11 月 29 日 14:20 从杭州仓发出，承运商顺丰速运，当前在「杭州转运中心」，预计 **12 月 1 日**送达。\n\n需要我帮你设置派送提醒吗？`,
    };
  }

  // 3) 退款时效 / 政策咨询（走 RAG）
  if (/退款|退货|多久到账|时效/.test(text)) {
    return {
      ...tail,
      thinking: ['这是政策类咨询，先从知识库检索退款时效条款，再结合政策原文回答。'],
      citations: [
        {
          chunkId: 'chunk_demo_2', docName: '售后政策说明.md',
          snippet: '退款审核通过后，款项将原路退回，一般 1-3 个工作日到账；银行卡渠道可能延迟至 5 个工作日。',
          score: 0.592,
        },
      ],
      answer:
        '根据售后政策：订单签收后 **7 天内**可申请无理由退货；退款审核通过后，款项**原路退回，一般 1-3 个工作日到账**，银行卡渠道可能延迟至 5 个工作日。\n\n如果你的订单还在运输中，可以直接拒收，这样处理会更快。',
    };
  }

  // 4) 发票
  if (/发票|开票|抬头|税号/.test(text)) {
    return {
      ...tail,
      thinking: ['发票属于政策咨询，检索知识库「发票说明」章节。'],
      citations: [
        {
          chunkId: 'chunk_demo_3', docName: '售后政策说明.md',
          snippet: '订单完成后 30 天内可申请开票，支持电子普票与增值税专用发票。',
          score: 0.531,
        },
      ],
      answer:
        '可以的。订单完成后 **30 天内**可在「我的订单 → 申请开票」提交，支持**电子普票**与**增值税专票**。\n\n专票需要提供公司名称、纳税人识别号、开户行及账号，提交后 3 个工作日内开具并发送到你的邮箱。',
    };
  }

  // 5) 运费
  if (/运费|包邮|邮费/.test(text)) {
    return {
      ...tail,
      thinking: ['运费属于政策咨询，检索知识库「运费规则」章节。'],
      citations: [
        {
          chunkId: 'chunk_demo_4', docName: '售后政策说明.md',
          snippet: '普通会员单笔满 99 元包邮，未满收取 8 元运费；黄金及以上会员全场包邮。',
          score: 0.487,
        },
      ],
      answer:
        '运费规则：普通会员单笔**满 99 元包邮**，未满收取 8 元；黄金及以上会员**全场包邮**。\n\n新疆、西藏等偏远地区会额外加收 5 元，具体以结算页展示为准。',
    };
  }

  // 6) 会员
  if (/会员|权益|等级/.test(text)) {
    return {
      ...tail,
      thinking: ['会员权益是标准话术，直接按三档说明回答。'],
      answer:
        '当前会员分三档：\n\n- **普通会员**：免运费门槛 ¥99\n- **黄金会员**：全场包邮 + 每月 2 张 ¥10 无门槛券\n- **铂金会员**：额外享专属客服与 30 天价保\n\n升级按近 12 个月消费金额自动判定。',
    };
  }

  // 7) 兜底
  return {
    ...tail,
    thinking: [
      '用户问题未命中明确意图，先判断是否需要工具；本次无需调用工具。',
      '组织一段简洁回答，并引导用户补充订单号或具体诉求。',
    ],
    answer:
      '我可以帮你处理这几类问题：\n\n1. **订单物流** —— 提供订单号即可查询实时节点\n2. **退款售后** —— 查询时效、发起退款申请\n3. **发票与运费** —— 开票规则、包邮门槛\n\n你把具体问题（或订单号）发我，我来处理。',
  };
}

function buildSseSteps(input: string, conversationId: string): { steps: SseStep[]; final: string; blocked: boolean } {
  const plan = planReply(input, demoGuardrailCheck(input, 'input').text);
  const traceId = `tr_demo_${Date.now().toString(36)}`;
  const steps: SseStep[] = [{ event: 'trace', data: { traceId } }];

  if (plan.sanitized) {
    steps.push({
      event: 'guardrail',
      data: {
        stage: 'input', action: 'sanitized', eventType: plan.sanitized.eventType,
        ruleName: plan.sanitized.ruleName, severity: plan.sanitized.severity,
        message: plan.sanitized.message,
      },
    });
  }

  if (plan.blocked) {
    steps.push({
      event: 'guardrail',
      data: {
        stage: 'input', action: 'blocked', eventType: 'prompt_injection',
        ruleName: 'prompt_injection.regex.ignore_instructions', severity: 'high',
        message: plan.blocked.message,
      },
    });
    steps.push({ event: 'error', data: { code: 42201, message: plan.blocked.message } });
    steps.push({ event: 'done', data: { messageId: `msg_${seq()}`, usage: { promptTokens: 0, completionTokens: 0 }, cost: 0, latencyMs: 88 } });
    return { steps, final: plan.blocked.message, blocked: true };
  }

  for (const t of plan.thinking) steps.push({ event: 'thinking', data: { delta: t + '\n' } });

  if (plan.tool) {
    const executionId = `exec_demo_${seq()}`;
    steps.push({ event: 'tool_call', data: { toolName: plan.tool.name, arguments: plan.tool.args, executionId } });
    steps.push({ event: 'tool_result', data: { executionId, result: plan.tool.result, status: 'success' } });
  }

  if (plan.citations) {
    for (const c of plan.citations) steps.push({ event: 'citation', data: c });
  }

  for (const delta of splitTokens(plan.answer)) steps.push({ event: 'token', data: { delta } });

  // 输出侧护栏：如果回答里含 PII（演示数据不会触发，保留真实链路结构）
  const outGuard = demoGuardrailCheck(plan.answer, 'output');
  if (outGuard.action === 'sanitized') {
    steps.push({
      event: 'guardrail',
      data: {
        stage: 'output', action: 'sanitized', eventType: 'pii', ruleName: 'pii.auto',
        severity: 'medium', message: outGuard.reason || '输出含个人信息，已脱敏。',
        replacement: outGuard.text,
      },
    });
  }

  steps.push({
    event: 'done',
    data: {
      messageId: `msg_${seq()}`,
      usage: { promptTokens: 1280 + plan.answer.length, completionTokens: plan.answer.length },
      cost: 0.0031,
      latencyMs: 2400 + plan.answer.length * 3,
      lowConfidence: false,
    },
  });

  // 落库演示数据：把本轮消息写进内存存储，切换会话后仍可见
  const conv = store.conversations.find((c) => c.id === conversationId);
  const list = store.messages[conversationId] ?? (store.messages[conversationId] = []);
  list.push({ id: `msg_${seq()}`, role: 'user', content: demoGuardrailCheck(input, 'input').text });
  list.push({
    id: `msg_${seq()}`, role: 'assistant', content: plan.answer,
    thinking: plan.thinking.join('\n'),
    tool_calls: plan.tool ? JSON.stringify([{ toolName: plan.tool.name, arguments: plan.tool.args, executionId: 'exec_demo_live' }]) : null,
    tool_results: plan.tool ? JSON.stringify([{ executionId: 'exec_demo_live', status: 'success', result: plan.tool.result }]) : null,
    citations: plan.citations ? JSON.stringify(plan.citations) : null,
    token_prompt: 1280, token_completion: plan.answer.length, latency_ms: 2400,
  });
  if (conv) {
    conv.message_count = list.length;
    conv.updated_at = new Date().toISOString();
  }

  store.traces.unshift({
    id: traceId.replace('tr_demo_', 'tr_demo_'),
    conversation_id: conversationId,
    agent_id: agent.id,
    status: 'success',
    input_text: demoGuardrailCheck(input, 'input').text.slice(0, 120),
    output_text: plan.answer.slice(0, 120),
    total_latency_ms: 2400 + plan.answer.length * 3,
    token_prompt: 1280,
    token_completion: plan.answer.length,
    cost_cny: 0.0031,
    model_name: agent.model_name,
    error: null,
    created_at: new Date().toISOString(),
  });

  return { steps, final: plan.answer, blocked: false };
}

function sseResponse(steps: SseStep[], signal?: AbortSignal | null): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const close = () => {
        if (!closed) {
          closed = true;
          try { controller.close(); } catch { /* 已关闭 */ }
        }
      };
      signal?.addEventListener('abort', close);
      for (const step of steps) {
        if (closed) break;
        controller.enqueue(encoder.encode(`event: ${step.event}\ndata: ${JSON.stringify(step.data)}\n\n`));
        // token 走得快一点，其余事件留出可视停顿
        const base = step.event === 'token' ? 18 : step.event === 'thinking' ? 260 : 120;
        await sleep(base * LATENCY);
      }
      close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}

/* -------------------------------------------------------------- 路由匹配 */

function findTrace(id: string) {
  return store.traces.find((t) => t.id === id) ?? store.traces[0];
}

function handle(pathname: string, method: string, body: unknown, url: URL, signal?: AbortSignal | null): Response | null {
  const p = pathname.replace(/^\/api\/v1/, '');
  const m = method.toUpperCase();

  /* 认证 */
  if (p === '/auth/login' && m === 'POST') {
    const u = (body as { username?: string })?.username || 'demo';
    return ok({
      accessToken: `demo.token.${btoa(u)}`,
      user: { id: 'user_demo', username: u, role: 'owner' },
    });
  }
  if (p === '/auth/me') return ok({ id: 'user_demo', username: 'demo', role: 'owner' });

  /* Agent */
  if (p === '/agents' && m === 'GET') return ok(agents);

  /* 会话 */
  if (p === '/conversations' && m === 'GET') {
    return ok({ list: store.conversations, total: store.conversations.length });
  }
  if (p === '/conversations' && m === 'POST') {
    const b = body as { title?: string; agentId?: string };
    const conv = {
      id: `conv_demo_${seq()}`,
      agent_id: b?.agentId ?? agent.id,
      title: b?.title ?? '新会话',
      status: 'active',
      message_count: 0,
      updated_at: new Date().toISOString(),
    };
    store.conversations.unshift(conv);
    store.messages[conv.id] = [];
    return ok(conv);
  }
  const msgMatch = p.match(/^\/conversations\/([^/]+)\/messages$/);
  if (msgMatch) {
    const id = msgMatch[1];
    if (m === 'GET') return ok({ list: store.messages[id] ?? [] });
    if (m === 'POST') {
      const content = String((body as { content?: string })?.content ?? '');
      const { steps } = buildSseSteps(content, id);
      return sseResponse(steps, signal);
    }
  }

  /* Trace */
  if (p === '/traces/metrics' && m === 'GET') {
    // 演示模式下新发的消息也会写进 store，指标跟着实时变化
    return ok(buildTraceMetrics(store.traces, store.toolExecutions));
  }
  if (p === '/traces' && m === 'GET') {
    const convId = url.searchParams.get('conversationId');
    const limit = Number(url.searchParams.get('limit') ?? 50);
    const list = (convId ? store.traces.filter((t) => t.conversation_id === convId) : store.traces).slice(0, limit);
    return ok({ list, total: list.length, hasMore: false });
  }
  const traceReplay = p.match(/^\/traces\/([^/]+)\/replay$/);
  if (traceReplay) return ok(buildReplaySteps(findTrace(traceReplay[1])));
  const traceOne = p.match(/^\/traces\/([^/]+)$/);
  if (traceOne) return ok(buildTraceDetail(findTrace(traceOne[1])));

  /* 工具 */
  if (p === '/tools/executions/all' && m === 'GET') return ok({ list: store.toolExecutions });
  if (p === '/tools' && m === 'GET') return ok(store.tools);
  if (p === '/tools' && m === 'POST') {
    const b = (body ?? {}) as {
      name?: string; displayName?: string; description?: string;
      schemaJson?: unknown; timeoutMs?: number; requireConfirmation?: boolean;
    };
    const row = {
      ...store.tools[0],
      id: `tool_demo_${seq()}`,
      name: b.name ?? 'new_tool',
      display_name: b.displayName ?? b.name ?? '新工具',
      description: b.description ?? '',
      schema_json: typeof b.schemaJson === 'string'
        ? b.schemaJson : JSON.stringify(b.schemaJson ?? { type: 'object', properties: {} }),
      timeout_ms: b.timeoutMs ?? 8000,
      require_confirmation: b.requireConfirmation ? 1 : 0,
      enabled: 1,
      created_at: new Date().toISOString(),
    };
    store.tools.push(row);
    return ok({ id: row.id, name: row.name });
  }
  const toolTest = p.match(/^\/tools\/([^/]+)\/test$/);
  if (toolTest) {
    const t = store.tools.find((x) => x.id === toolTest[1]) ?? store.tools[0];
    const result = t.name === 'query_order'
      ? { order_id: '202411001', status: 'shipped', current_node: '杭州转运中心', carrier: '顺丰速运', estimated_arrival: '2026-12-01' }
      : t.name === 'apply_refund'
        ? { refund_id: 'RF20261130002', status: 'reviewing', eta_days: '1-3' }
        : { hits: 3, top: '退款审核通过后 1-3 个工作日到账' };
    const b = (body ?? {}) as { arguments?: unknown };
    const row = {
      id: `exec_demo_${seq()}`,
      tool_name: t.name,
      arguments: JSON.stringify(b.arguments ?? {}),
      result: JSON.stringify(result),
      status: 'success',
      error: null as string | null,
      latency_ms: 200 + Math.floor(Math.random() * 300),
      created_at: new Date().toISOString(),
    };
    store.toolExecutions.unshift(row);
    return ok({
      executionId: row.id,
      toolName: t.name,
      status: 'success',
      result,
    });
  }
  const toolOne = p.match(/^\/tools\/([^/]+)$/);
  if (toolOne) {
    const idx = store.tools.findIndex((t) => t.id === toolOne[1]);
    if (idx < 0) return ok({ updated: false, deleted: false });
    if (m === 'DELETE') {
      store.tools.splice(idx, 1);
      return ok({ deleted: true });
    }
    if (m === 'GET') return ok(store.tools[idx]);
    if (m === 'PATCH' && body) {
      const b = body as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (b.enabled !== undefined) patch.enabled = b.enabled ? 1 : 0;
      if (b.displayName !== undefined) patch.display_name = String(b.displayName);
      if (b.description !== undefined) patch.description = String(b.description);
      if (b.endpoint !== undefined) patch.endpoint = b.endpoint === null ? null : String(b.endpoint);
      if (b.timeoutMs !== undefined) patch.timeout_ms = Number(b.timeoutMs);
      if (b.requireConfirmation !== undefined) patch.require_confirmation = b.requireConfirmation ? 1 : 0;
      if (b.schemaJson !== undefined) {
        patch.schema_json = typeof b.schemaJson === 'string' ? b.schemaJson : JSON.stringify(b.schemaJson);
      }
      Object.assign(store.tools[idx], patch);
      return ok(store.tools[idx]);
    }
    return ok({ updated: true });
  }

  /* MCP */
  if (p === '/mcp/servers' && m === 'GET') return ok(store.mcpServers);
  if (p === '/mcp/servers' && m === 'POST') {
    const b = body as { name?: string; url?: string };
    const row = { id: `mcp_demo_${seq()}`, name: b?.name ?? 'new-server', url: b?.url ?? '', status: 'connected', tool_count: 2 };
    store.mcpServers.push(row);
    return ok({ id: row.id });
  }
  const mcpRefresh = p.match(/^\/mcp\/servers\/([^/]+)\/refresh$/);
  if (mcpRefresh) return ok({ toolCount: 2, isMock: false });
  const mcpOne = p.match(/^\/mcp\/servers\/([^/]+)$/);
  if (mcpOne) return ok({ deleted: true });

  /* 评测 */
  if (p === '/eval/datasets' && m === 'GET') return ok(evalDatasets);
  if (p === '/eval/datasets' && m === 'POST') {
    const b = body as { name?: string; description?: string };
    return ok({
      id: `ds_demo_${seq()}`, name: b?.name ?? '新数据集', description: b?.description ?? null,
      agent_id: agent.id, version: 1, case_count: 0, created_at: new Date().toISOString(),
    });
  }
  const evalCasesM = p.match(/^\/eval\/datasets\/([^/]+)\/cases$/);
  if (evalCasesM) {
    if (m === 'GET') return ok(evalCases);
    return ok({ id: `case_demo_${seq()}` });
  }
  const evalRunM = p.match(/^\/eval\/datasets\/([^/]+)\/run$/);
  if (evalRunM && m === 'POST') return ok(evalRuns[0]);
  if (p === '/eval/runs' && m === 'GET') return ok(evalRuns);
  if (p === '/eval/compare' && m === 'POST') return ok(evalCompare);
  const evalResultsM = p.match(/^\/eval\/runs\/([^/]+)\/results$/);
  if (evalResultsM) return ok(evalResults);
  const evalRunOne = p.match(/^\/eval\/runs\/([^/]+)$/);
  if (evalRunOne) return ok(evalRuns.find((r) => r.id === evalRunOne[1]) ?? evalRuns[0]);
  const evalCaseOne = p.match(/^\/eval\/cases\/([^/]+)$/);
  if (evalCaseOne) return ok({ deleted: true });
  const evalDatasetOne = p.match(/^\/eval\/datasets\/([^/]+)$/);
  if (evalDatasetOne) return ok({ deleted: true });

  /* RAG */
  if (p === '/rag/knowledge-bases' && m === 'GET') return ok(knowledgeBases);
  if (p === '/rag/knowledge-bases' && m === 'POST') {
    const b = body as { name?: string; description?: string };
    return ok({
      id: `kb_demo_${seq()}`, name: b?.name ?? '新知识库', description: b?.description ?? null,
      chunk_size: 420, chunk_overlap: 60, top_k: 5, similarity_threshold: 0.35,
      rerank_enabled: 1, status: 'ready', doc_count: 0, chunk_count: 0,
      created_at: new Date().toISOString(),
    });
  }
  const kbDocsM = p.match(/^\/rag\/knowledge-bases\/([^/]+)\/documents$/);
  if (kbDocsM) {
    if (m === 'GET') return ok(documents);
    return ok(documents[0]);
  }
  const kbChunksM = p.match(/^\/rag\/knowledge-bases\/([^/]+)\/chunks$/);
  if (kbChunksM) return ok(chunks);
  const kbSearchM = p.match(/^\/rag\/knowledge-bases\/([^/]+)\/search$/);
  if (kbSearchM) {
    const b = body as { query?: string; topK?: number };
    return ok(buildRetrieveResult(b?.query ?? '', b?.topK ?? 3));
  }
  const kbOne = p.match(/^\/rag\/knowledge-bases\/([^/]+)$/);
  if (kbOne) return ok({ updated: true });
  const ragCfgM = p.match(/^\/rag\/agents\/([^/]+)\/config$/);
  if (ragCfgM) {
    if (m === 'PATCH' && body) {
      const b = body as { ragConfig?: typeof store.ragConfig.ragConfig };
      if (b.ragConfig) store.ragConfig.ragConfig = { ...store.ragConfig.ragConfig, ...b.ragConfig };
    }
    return ok(store.ragConfig);
  }
  const ragDocOne = p.match(/^\/rag\/documents\/([^/]+)(\/reindex)?$/);
  if (ragDocOne) return ok(ragDocOne[2] ? { reindexed: true } : { deleted: true });

  /* 安全护栏 */
  if (p === '/guardrail/stats' && m === 'GET') return ok(guardrailStats);
  if (p === '/guardrail/events' && m === 'GET') {
    const type = url.searchParams.get('eventType');
    const severity = url.searchParams.get('severity');
    const action = url.searchParams.get('action');
    let list = store.guardrailEvents;
    if (type) list = list.filter((e) => e.event_type === type);
    if (severity) list = list.filter((e) => e.severity === severity);
    if (action) list = list.filter((e) => e.action === action);
    return ok({ list, total: list.length });
  }
  if (p === '/guardrail/test' && m === 'POST') {
    const b = body as { text?: string; stage?: 'input' | 'output' };
    const r = demoGuardrailCheck(b?.text ?? '', b?.stage ?? 'input');
    return ok({
      allowed: r.allowed, action: r.action, text: r.text, reason: r.reason,
      matches: r.matches.map((x) => ({
        ruleName: x.ruleName, eventType: x.eventType, severity: x.severity,
        action: x.action, snippet: x.snippet, detail: {},
      })),
    });
  }
  const grCfgM = p.match(/^\/guardrail\/agents\/([^/]+)\/config$/);
  if (grCfgM) {
    if (m === 'PATCH' && body) {
      const b = body as { config?: typeof store.guardrailConfig };
      if (b.config) store.guardrailConfig = { ...store.guardrailConfig, ...b.config };
    }
    return ok({ agentId: agent.id, agentName: agent.name, config: store.guardrailConfig });
  }

  /* 人工确认 */
  if (p === '/review/queue' && m === 'GET') {
    const status = url.searchParams.get('status') ?? 'pending';
    return ok(store.reviews.filter((r) => r.status === status));
  }
  const reviewAct = p.match(/^\/review\/queue\/([^/]+)\/(approve|reject)$/);
  if (reviewAct) {
    const row = store.reviews.find((r) => r.id === reviewAct[1]);
    if (row) row.status = reviewAct[2] === 'approve' ? 'approved' : 'rejected';
    return ok({ ok: true });
  }

  /* Prompt 实验室（演示数据，行为对齐 ai-service 的 /v1/prompts 与 /v1/experiments） */
  if (p === '/prompts/templates' && m === 'GET') return ok(store.promptTemplates);
  if (p === '/prompts/templates' && m === 'POST') {
    const b = body as { name?: string; scene?: string; description?: string };
    const row = {
      id: seq(), name: b?.name || 'new-template', scene: b?.scene || 'custom',
      description: b?.description || '', owner: 'demo', tags: [],
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    store.promptTemplates.push(row);
    return ok({ id: row.id, name: row.name });
  }
  const pvVer = p.match(/^\/prompts\/([^/]+)\/versions$/);
  if (pvVer) {
    const tpl = store.promptTemplates.find((t) => t.name === decodeURIComponent(pvVer[1]));
    if (m === 'GET') return ok(store.promptVersions.filter((v) => v.template_id === tpl?.id));
    if (m === 'POST' && tpl) {
      const b = body as { content?: string; changeNote?: string; variables?: string[]; parentId?: number };
      const histories = store.promptVersions.filter((v) => v.template_id === tpl.id);
      const row = {
        id: seq(), template_id: tpl.id, version_no: Math.max(0, ...histories.map((v) => v.version_no)) + 1,
        content: b?.content || '', content_hash: Math.random().toString(16).slice(2, 14),
        variables: b?.variables || [], parent_id: b?.parentId ?? histories[0]?.id ?? null,
        change_note: b?.changeNote || '', author: 'demo', status: 'draft', created_at: new Date().toISOString(),
      };
      store.promptVersions.push(row);
      return ok(row);
    }
  }
  const pvPub = p.match(/^\/prompts\/([^/]+)\/published$/);
  if (pvPub && m === 'GET') {
    const tpl = store.promptTemplates.find((t) => t.name === decodeURIComponent(pvPub[1]));
    return ok(store.promptVersions.find((v) => v.template_id === tpl?.id && v.status === 'prod') || {});
  }
  const pvAct = p.match(/^\/prompts\/([^/]+)\/(versions\/(\d+)\/publish|rollback|diff|render)$/);
  if (pvAct) {
    const tpl = store.promptTemplates.find((t) => t.name === decodeURIComponent(pvAct[1]));
    const action = pvAct[2];
    if (action.startsWith('versions/') && m === 'POST') {
      const vid = Number(pvAct[3]);
      const status = (body as { status?: string })?.status || 'prod';
      const v = store.promptVersions.find((x) => x.id === vid);
      if (v) v.status = status;
      return ok({ ok: true, versionId: vid, status });
    }
    if (action === 'rollback' && m === 'POST') {
      const vid = Number((body as { versionId?: number })?.versionId || 0);
      const v = store.promptVersions.find((x) => x.id === vid);
      if (v) v.status = 'prod';
      return ok({ ok: true, rolledBackTo: v });
    }
    if (action === 'diff' && m === 'GET') {
      const from = store.promptVersions.find((x) => x.id === Number(url.searchParams.get('from_id')));
      const to = store.promptVersions.find((x) => x.id === Number(url.searchParams.get('to_id')));
      const lines = [
        `--- v${from?.version_no ?? '?'}`, `+++ v${to?.version_no ?? '?'}`,
        ...(from?.content || '').split('\n').map((l) => `-${l}`),
        ...(to?.content || '').split('\n').map((l) => `+${l}`),
      ];
      return ok({ diff: lines.join('\n') });
    }
    if (action === 'render' && m === 'POST' && tpl) {
      const v = store.promptVersions.find((x) => x.id === (body as { versionId?: number })?.versionId)
        || store.promptVersions.find((x) => x.template_id === tpl.id && x.status === 'prod');
      return ok({ rendered: v?.content || '（无可用版本）' });
    }
  }

  if (p === '/experiments' && m === 'GET') return ok(store.promptExperiments);
  if (p === '/experiments' && m === 'POST') {
    const b = body as { templateId?: number; variantA?: number; variantB?: number; name?: string; trafficSplit?: number; sampleMin?: number };
    const row = {
      id: seq(), template_id: b?.templateId || 0, name: b?.name || '',
      variant_a: b?.variantA || 0, variant_b: b?.variantB || 0,
      traffic_split: b?.trafficSplit ?? 0.5, metric: 'judge_score', sample_min: b?.sampleMin ?? 30,
      start_at: new Date().toISOString(), end_at: null, result: null, winner: null, status: 'running',
    };
    store.promptExperiments.push(row);
    return ok(row);
  }
  const expEval = p.match(/^\/experiments\/(\d+)\/evaluate$/);
  if (expEval && m === 'POST') {
    const exp = store.promptExperiments.find((e) => e.id === Number(expEval[1]));
    const result = {
      n_a: 30, n_b: 30, mean_a: 0.78, mean_b: 0.84, lift: 0.0769, t_stat: 2.1,
      p_value: 0.038, significant: true, ci95: [0.005, 0.149] as [number, number], winner: exp?.variant_b ?? 0,
      auto_promoted: Boolean((body as { autoPromote?: boolean })?.autoPromote),
    };
    if (exp) { exp.result = result; exp.winner = result.winner; exp.status = result.auto_promoted ? 'promoted' : 'running'; }
    return ok(result);
  }

  return null;
}

/* ------------------------------------------------------------ 装载入口 */

let installed = false;

export function installDemoFetch(): void {
  if (installed) return;
  installed = true;
  const native = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(rawUrl, window.location.origin);
    } catch {
      return native(input as RequestInfo, init);
    }
    if (!url.pathname.startsWith('/api/v1')) return native(input as RequestInfo, init);

    let body: unknown = undefined;
    if (init?.body && typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = undefined; }
    }
    const res = handle(url.pathname, init?.method ?? 'GET', body, url, init?.signal);
    if (res) return res;
    // 未覆盖的接口统一返回空成功，避免页面报错白屏
    return ok({ list: [], total: 0 });
  };

  // 便于在控制台确认演示模式已生效
  console.info(
    '%c[AgentOps] 演示模式已启用：接口数据由前端内置数据集提供，非真实后端。',
    'color:#0052d9;font-weight:600',
  );
}
