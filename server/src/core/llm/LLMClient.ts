import OpenAI from 'openai';
import { config } from '../../config/index.js';
import type { Usage } from '../../types/index.js';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatResult {
  content: string;
  thinking?: string;
  toolCalls: ToolCall[];
  usage: Usage;
}

export interface RagContextItem {
  documentName: string;
  heading: string;
  content: string;
  snippet: string;
}

export interface ChatOptions {
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant' | 'tool'; content: string; tool_call_id?: string }>;
  tools?: ToolDefinition[];
  ragContext?: RagContextItem[];
  model?: string;
  temperature?: number;
  onToken?: (delta: string) => void;
  onThinking?: (delta: string) => void;
  signal?: AbortSignal;
}

const client = config.useMockLLM
  ? null
  : new OpenAI({
      apiKey: config.openaiApiKey,
      baseURL: config.openaiBaseUrl,
    });

export class LLMClient {
  get isMock(): boolean {
    return config.useMockLLM;
  }

  async chat(opts: ChatOptions): Promise<ChatResult> {
    return config.useMockLLM ? this.mockChat(opts) : this.realChat(opts);
  }

  private async realChat(opts: ChatOptions): Promise<ChatResult> {
    const ragSection = opts.ragContext?.length
      ? '\n\n## 知识库参考\n请优先依据以下片段回答，并在引用处用 [序号] 标注出处；片段不足以回答时明确说明。\n' +
        opts.ragContext
          .map(
            (c, i) =>
              `[${i + 1}] 来源：${c.documentName}${c.heading ? ` / ${c.heading}` : ''}\n${c.content.slice(0, 900)}`,
          )
          .join('\n\n')
      : '';
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: 'system', content: opts.systemPrompt + ragSection },
      ...opts.messages.map((m) => {
        if (m.role === 'tool') {
          return { role: 'tool' as const, content: m.content, tool_call_id: m.tool_call_id! };
        }
        return { role: m.role, content: m.content };
      }),
    ];

    const modelName = opts.model ?? config.defaultModel;
    const createStream = () =>
      client!.chat.completions.create(
        {
          model: modelName,
          messages,
          temperature: opts.temperature ?? 0.3,
          tools: opts.tools?.map((t) => ({
            type: 'function' as const,
            function: { name: t.name, description: t.description, parameters: t.parameters },
          })),
          stream: true,
          stream_options: { include_usage: true },
        },
        { signal: opts.signal },
      );

    let stream: Awaited<ReturnType<typeof createStream>>;
    try {
      stream = await createStream();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `LLM 调用失败（模型 ${modelName}，供应商 ${config.openaiBaseUrl}）：${detail}`,
      );
    }

    let content = '';
    let toolCalls: ToolCall[] = [];
    let usage: Usage = { promptTokens: 0, completionTokens: 0 };

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (delta?.content) {
        content += delta.content;
        opts.onToken?.(delta.content);
      }
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolCalls[idx])
            toolCalls[idx] = { id: tc.id ?? `call_${idx}`, name: '', arguments: '' };
          if (tc.function?.name) toolCalls[idx].name += tc.function.name;
          if (tc.function?.arguments) toolCalls[idx].arguments += tc.function.arguments;
        }
      }
      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens,
          completionTokens: chunk.usage.completion_tokens,
        };
      }
    }
    return { content, toolCalls: toolCalls.filter(Boolean), usage };
  }

  /** 无 API Key 时的演示模式：根据关键词模拟工具调用和流式输出 */
  private async mockChat(opts: ChatOptions): Promise<ChatResult> {
    const lastUser = [...opts.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const hasToolResult = opts.messages.some((m) => m.role === 'tool');
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

    // 第一轮：识别工具调用意图。区分「知识咨询」与「明确操作」——
    // 「退款多久到账」属于知识问题，应走 RAG；「订单 xxx 帮我退款」才是工具操作。
    const wantsTool =
      /订单|退款|查询/.test(lastUser) &&
      (/\d{6,}/.test(lastUser) || /帮我|申请|我要|查一下/.test(lastUser));
    if (wantsTool && !hasToolResult && opts.tools?.length) {
      const orderId = lastUser.match(/\d{6,}/)?.[0] ?? '202411001';
      const wantRefund = /退款|退货|退钱/.test(lastUser);
      const tool = wantRefund
        ? (opts.tools.find((t) => /refund/i.test(t.name)) ?? opts.tools[0])
        : (opts.tools.find((t) => /order/i.test(t.name)) ?? opts.tools[0]);
      opts.onThinking?.(
        wantRefund
          ? '用户想退款，这是敏感操作，需要调用退款工具并等待人工确认……\n'
          : '用户想查询订单，需要先调用工具获取真实数据……\n',
      );
      await delay(150);
      const args = wantRefund
        ? { order_id: orderId, amount: 299, reason: '用户申请退款' }
        : { order_id: orderId };
      return {
        content: '',
        toolCalls: [
          {
            id: `call_mock_${Date.now()}`,
            name: tool.name,
            arguments: JSON.stringify(args),
          },
        ],
        usage: { promptTokens: 180, completionTokens: 32 },
      };
    }

    // 第二轮：拿到工具结果后生成最终回答
    let answer: string;
    if (hasToolResult) {
      const toolMsg = opts.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '{}';
      let order: Record<string, unknown> = {};
      try {
        order = JSON.parse(toolMsg);
      } catch {
        /* 忽略解析失败 */
      }
      if (order.refund_id) {
        answer = `退款申请已提交，单号 ${order.refund_id}，金额 ¥${order.amount}，预计 ${order.eta ?? '1-3 个工作日'} 到账。如有其他问题，随时告诉我。`;
      } else if (order.error) {
        answer = `抱歉，操作未完成：${order.error}。如需继续，请重新发起或联系人工客服。`;
      } else if (order.order_id) {
        answer = `已为您查询到订单 ${order.order_id} 的信息：当前状态为「${order.status === 'shipped' ? '已发货' : order.status}」，承运商${order.carrier ?? '待确认'}，运单号 ${order.tracking_no ?? '待生成'}，预计 ${order.eta ?? '近期'} 送达。如有其他问题，随时告诉我。`;
      } else {
        answer = `已为您处理完成：${toolMsg}。如有其他问题，随时告诉我。`;
      }
    } else if (opts.ragContext?.length) {
      // 演示模式：直接基于检索到的知识片段生成回答，验证 RAG 注入链路
      const top = opts.ragContext[0];
      const heading = top.heading ? `（${top.heading}）` : '';
      answer = `根据知识库《${top.documentName}》${heading}的相关内容：${top.snippet}。以上信息来自知识库，如有出入请以官方说明为准。`;
    } else if (/发票/.test(lastUser)) {
      answer =
        '电子发票可在订单详情页「申请发票」入口自助开具，通常在 24 小时内发送到您的邮箱。纸质发票请联系人工客服。';
    } else {
      answer = `您好！我是智能客服助手。已收到您的问题：「${lastUser}」。我会尽力为您解答——目前运行在演示模式（未配置 API Key），配置 OPENAI_API_KEY 后将接入真实模型。`;
    }

    opts.onThinking?.('已整理好回答，正在输出……\n');
    await delay(120);
    for (const ch of answer) {
      if (opts.signal?.aborted) break;
      opts.onToken?.(ch);
      await delay(12);
    }
    return {
      content: answer,
      toolCalls: [],
      usage: { promptTokens: 220, completionTokens: Math.ceil(answer.length / 2) },
    };
  }
}

export const llm = new LLMClient();
