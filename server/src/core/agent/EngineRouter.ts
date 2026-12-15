import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from '../../config/index.js';
import { conversationRepository } from '../../db/repositories/ConversationRepository.js';
import { outboundTraceparent } from '../../observability/otel.js';
import { ok, fail } from '../../utils/response.js';
import type { StreamEvent, Usage } from '../../types/index.js';
import { summaryService } from './SummaryService.js';

export interface ProxyOptions {
  conversationId: string;
  tenantId: string;
  agentId: string;
  userId: string | null;
  content: string;
  stream: boolean;
}

/**
 * 双引擎路由器：AGENT_ENGINE=langgraph 时，把对话请求转发到 Python ai-service。
 * SSE 事件字节级透传（不解析、不改写），前端 useChatSSE.ts 与全部页面零改动。
 * Node 侧仍负责用户/助手消息落库，保证历史记录与会话管理不变。
 */
export class EngineRouter {
  get enabled(): boolean {
    return config.agentEngine === 'langgraph';
  }

  private traceparent(req: Request): string {
    // SDK 启用时优先用 OTel propagator 从 active span 注入，继承 Java 传入的 traceId；
    // 未启用时保留原有「有 incoming 则透传、否则新生成」逻辑（正则放宽到合法 sampled 标志）。
    return outboundTraceparent(req.headers.traceparent);
  }

  async proxy(opts: ProxyOptions, req: Request, res: Response): Promise<void> {
    const started = Date.now();
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`${config.aiServiceUrl}/v1/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          traceparent: this.traceparent(req),
          'X-Agent-Id': opts.agentId,
          'X-Tenant-Id': opts.tenantId,
        },
        body: JSON.stringify({
          content: opts.content,
          conversation_id: opts.conversationId,
          agent_id: opts.agentId,
          tenant_id: opts.tenantId,
          stream: true,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (opts.stream) {
        res.write(
          `event: error\ndata: ${JSON.stringify({ type: 'error', code: 50002, message: `AI 服务不可用: ${msg}` })}\n\n`,
        );
        res.end();
      } else {
        fail(res, 50002, 502, `AI 服务不可用: ${msg}`);
      }
      return;
    }

    if (!upstream.ok || !upstream.body) {
      const msg = `AI 服务返回 ${upstream.status}`;
      if (opts.stream) {
        res.write(
          `event: error\ndata: ${JSON.stringify({ type: 'error', code: 50002, message: msg })}\n\n`,
        );
        res.end();
      } else {
        fail(res, 50002, 502, msg);
      }
      return;
    }

    if (opts.stream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-AI-Engine', 'langgraph');
      const tp = upstream.headers.get('traceparent');
      if (tp) res.setHeader('traceparent', tp);
      res.flushHeaders?.();
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let answer = '';
    let traceId = '';
    let messageId = '';
    let usage: Usage = { promptTokens: 0, completionTokens: 0 };
    const events: StreamEvent[] = [];

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (opts.stream && !controller.signal.aborted) res.write(text);

        buffer += text;
        let sep: number;
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const raw = block.match(/^data: (.+)$/m)?.[1];
          if (!raw) continue;
          let event: StreamEvent;
          try {
            event = JSON.parse(raw) as StreamEvent;
          } catch {
            continue;
          }
          events.push(event);
          if (event.type === 'trace') traceId = event.traceId;
          if (event.type === 'token') answer += event.delta;
          if (event.type === 'done') {
            messageId = event.messageId;
            usage = event.usage;
          }
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        console.error('[engine-router] 上游流读取失败:', err);
      }
    } finally {
      // 助手消息落库：与 Node 引擎保持一致的会话历史体验
      if (answer && !controller.signal.aborted) {
        conversationRepository.insertMessage({
          id: messageId || `msg_${randomBytes(6).toString('hex')}`,
          conversationId: opts.conversationId,
          tenantId: opts.tenantId,
          role: 'assistant',
          content: answer,
          citations: JSON.stringify(events.filter((e) => e.type === 'citation')),
          tokenPrompt: usage.promptTokens,
          tokenCompletion: usage.completionTokens,
          latencyMs: Date.now() - started,
          status: 'done',
        });
        conversationRepository.incrementMessageCount(opts.conversationId);
        // 异步生成会话摘要（不阻塞响应，失败静默）
        void summaryService.generateIfNeeded(opts.conversationId, opts.tenantId);
      }
    }

    if (!opts.stream) {
      ok(res, { messageId, traceId, content: answer, events, engine: 'langgraph' });
      return;
    }
    res.end();
  }
}

export const engineRouter = new EngineRouter();
