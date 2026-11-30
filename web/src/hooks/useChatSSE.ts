import { useRef, useState } from 'react';
import { getToken } from '../api';
import type { ChatMessage, StreamEventType, GuardrailAction } from '../types';

interface Step {
  type: StreamEventType;
  payload: Record<string, unknown>;
}

export function useChatSSE(conversationId: string) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [sending, setSending] = useState(false);
  const [traceId, setTraceId] = useState('');
  const controllerRef = useRef<AbortController | null>(null);

  async function send(content: string) {
    if (!content.trim() || sending) return;
    setSending(true);
    setSteps([]);
    setMessages((prev) => [
      ...prev,
      { id: `local_${Date.now()}`, role: 'user', content },
      { id: `local_${Date.now() + 1}`, role: 'assistant', content: '', streaming: true },
    ]);

    const controller = new AbortController();
    controllerRef.current = controller;
    let buffer = '';

    try {
      const res = await fetch(`/api/v1/conversations/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({ content, stream: true }),
        signal: controller.signal,
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          const event = block.match(/^event: (.+)$/m)?.[1] as StreamEventType | undefined;
          const rawData = block.match(/^data: (.+)$/m)?.[1];
          if (!event || !rawData) continue;
          const payload = JSON.parse(rawData);
          setSteps((prev) => [...prev, { type: event, payload }]);

          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (!last || last.role !== 'assistant') return prev;
            switch (event) {
              case 'token':
                copy[copy.length - 1] = { ...last, content: last.content + (payload.delta ?? '') };
                break;
              case 'thinking':
                copy[copy.length - 1] = { ...last, thinking: (last.thinking ?? '') + (payload.delta ?? '') };
                break;
              case 'tool_call':
                copy[copy.length - 1] = {
                  ...last,
                  toolCalls: [...(last.toolCalls ?? []), {
                    toolName: String(payload.toolName), arguments: payload.arguments,
                    executionId: String(payload.executionId),
                  }],
                };
                break;
              case 'tool_result':
                copy[copy.length - 1] = {
                  ...last,
                  toolResults: [...(last.toolResults ?? []), {
                    executionId: String(payload.executionId), result: payload.result, status: String(payload.status),
                  }],
                };
                break;
              case 'citation':
                copy[copy.length - 1] = {
                  ...last,
                  citations: [...(last.citations ?? []), {
                    chunkId: String(payload.chunkId), docName: String(payload.docName),
                    snippet: String(payload.snippet), score: Number(payload.score),
                  }],
                };
                break;
              case 'guardrail': {
                const replacement = typeof payload.replacement === 'string' ? payload.replacement : undefined;
                copy[copy.length - 1] = {
                  ...last,
                  streaming: replacement ? false : last.streaming,
                  content: replacement ?? last.content,
                  guardrailEvents: [...(last.guardrailEvents ?? []), {
                    stage: String(payload.stage) as 'input' | 'output',
                    action: String(payload.action) as GuardrailAction,
                    eventType: String(payload.eventType),
                    ruleName: String(payload.ruleName),
                    severity: String(payload.severity),
                    message: String(payload.message ?? ''),
                  }],
                };
                break;
              }
              case 'trace':
                setTraceId(String(payload.traceId));
                break;
              case 'done':
                copy[copy.length - 1] = {
                  ...last, streaming: false, usage: payload.usage, latencyMs: payload.latencyMs,
                  lowConfidence: Boolean(payload.lowConfidence),
                };
                break;
              case 'error': {
                const blocked = last.guardrailEvents?.some((g) => g.action === 'blocked');
                copy[copy.length - 1] = {
                  ...last, streaming: false,
                  content: blocked ? String(payload.message ?? '') : last.content || `错误：${payload.message}`,
                };
                break;
              }
            }
            return copy;
          });
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setMessages((prev) => {
          const copy = [...prev];
          copy[copy.length - 1] = { ...copy[copy.length - 1], streaming: false, content: '连接中断' };
          return copy;
        });
      }
    } finally {
      setSending(false);
      controllerRef.current = null;
    }
  }

  function stop() {
    controllerRef.current?.abort();
  }

  /** 加载历史消息：打开已有会话时把数据库消息渲染出来 */
  function loadHistory(history: ChatMessage[]) {
    controllerRef.current?.abort();
    setMessages(history.map((m) => ({ ...m, streaming: false })));
    setSteps([]);
    setTraceId('');
    setSending(false);
  }

  /** 切换/新建会话时清空当前视图，避免消息串台 */
  function reset() {
    controllerRef.current?.abort();
    setMessages([]);
    setSteps([]);
    setTraceId('');
    setSending(false);
  }

  return { messages, steps, sending, traceId, send, stop, loadHistory, reset };
}
