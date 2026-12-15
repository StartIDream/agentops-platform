import { nanoid } from 'nanoid';
import { config } from '../../config/index.js';
import { agentRepository } from '../../db/repositories/AgentRepository.js';
import { conversationRepository } from '../../db/repositories/ConversationRepository.js';
import type { Agent, StreamEvent, Usage } from '../../types/index.js';
import { llm } from '../llm/LLMClient.js';
import { toolRegistry } from '../tools/ToolRegistry.js';
import { toolExecutor } from '../tools/ToolExecutor.js';
import { tracer } from '../trace/Tracer.js';
import { contextBuilder } from './ContextBuilder.js';
import { retrieveService } from '../rag/RetrieveService.js';
import type { RagContextItem } from '../llm/LLMClient.js';
import { guardrailService } from '../guardrail/GuardrailService.js';
import { reviewService } from '../review/ReviewService.js';
import { summaryService } from './SummaryService.js';

/** 解析模型：占位默认模型跟随环境 DEFAULT_MODEL，便于切换供应商而无需改库 */
function resolveModel(agentModel: string | null | undefined): string {
  const placeholder = 'gpt-4o-mini';
  if (!agentModel || (agentModel === placeholder && config.defaultModel !== placeholder)) {
    return config.defaultModel;
  }
  return agentModel;
}

/** 解析 Agent 护栏配置（安全解析，坏配置不阻断对话） */
function parseGuardrailConfig(agent: Agent): Record<string, unknown> {
  try {
    const raw = JSON.parse(agent.guardrail_config || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** 解析 Agent 工具白名单：兼容 [{toolId,enabled}] 与 ['tool_name'] 两种格式 */
function parseAllowedTools(agent: Agent): string[] {
  const version = agentRepository.getActiveVersionConfig(agent.id, agent.tenant_id);
  let configValue: unknown = version?.tools_config;
  if (!configValue) return [];
  try {
    configValue = JSON.parse(String(configValue));
  } catch {
    return [];
  }
  if (!Array.isArray(configValue)) return [];
  const names = configValue
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        return String(obj.name ?? obj.toolId ?? obj.tool_name ?? '');
      }
      return '';
    })
    .filter(Boolean);
  return names;
}

interface RagConfig {
  enabled: boolean;
  knowledgeBaseIds: string[];
  topK?: number;
  threshold?: number;
}

/** 解析 Agent 活跃版本的 RAG 配置 */
function parseRagConfig(agent: Agent): RagConfig {
  const version = agentRepository.getActiveVersionConfig(agent.id, agent.tenant_id);
  try {
    const raw = JSON.parse(version?.rag_config || '{}') as Record<string, unknown>;
    const ids = Array.isArray(raw.knowledgeBaseIds)
      ? raw.knowledgeBaseIds.filter((x): x is string => typeof x === 'string')
      : [];
    return {
      enabled: raw.enabled !== false && ids.length > 0,
      knowledgeBaseIds: ids,
      topK: typeof raw.topK === 'number' ? raw.topK : undefined,
      threshold: typeof raw.threshold === 'number' ? raw.threshold : undefined,
    };
  } catch {
    return { enabled: false, knowledgeBaseIds: [] };
  }
}

export interface RunOptions {
  agent: Agent;
  conversationId: string;
  tenantId: string;
  userId: string | null;
  input: string;
  onEvent: (e: StreamEvent) => void;
  signal: AbortSignal;
  trigger?: 'user' | 'api' | 'eval';
}

export class AgentRuntime {
  async run(opts: RunOptions): Promise<void> {
    const startedAt = Date.now();
    const modelName = resolveModel(opts.agent.model_name);
    const ctx = tracer.start({
      tenantId: opts.tenantId,
      conversationId: opts.conversationId,
      agentId: opts.agent.id,
      userId: opts.userId,
      inputText: opts.input,
      trigger: opts.trigger ?? 'user',
    });
    opts.onEvent({ type: 'trace', traceId: ctx.traceId });

    await tracer.run(ctx, async () => {
      const rootSpan = tracer.span('agent.run', 'agent', 0, {
        agentId: opts.agent.id,
        mode: opts.agent.mode,
        input: opts.input,
      });
      let spanFailed = false;
      const totalGuardUsage: Usage = { promptTokens: 0, completionTokens: 0 };
      await rootSpan.run(async () => {
        try {
          // D13 输入护栏：先脱敏/拦截，再送入 RAG 与模型
          const guardrailConfig = parseGuardrailConfig(opts.agent);
          const inputGuardSpan = tracer.span(
            'guardrail.input',
            'guardrail',
            Date.now() - startedAt,
            {
              stage: 'input',
              length: opts.input.length,
            },
          );
          const inputGuard = await inputGuardSpan.run(() =>
            guardrailService.check({
              tenantId: opts.tenantId,
              text: opts.input,
              stage: 'input',
              config: guardrailConfig,
              conversationId: opts.conversationId,
              traceId: ctx.traceId,
              userId: opts.userId,
              signal: opts.signal,
            }),
          );
          inputGuardSpan.finish({
            output: {
              action: inputGuard.action,
              matches: inputGuard.matches.map((m) => m.ruleName),
              sanitizedLength: inputGuard.text.length,
            },
          });
          for (const match of inputGuard.matches) {
            opts.onEvent({
              type: 'guardrail',
              stage: 'input',
              action: match.action,
              eventType: match.eventType,
              ruleName: match.ruleName,
              severity: match.severity,
              message: match.detail.reason
                ? String(match.detail.reason)
                : `命中规则 ${match.ruleName}`,
              matches: inputGuard.matches.length,
            });
          }
          if (!inputGuard.allowed) {
            const blocked =
              '抱歉，您输入的内容触发了安全策略，本次请求已被拦截。请调整表述后重试，或联系人工客服。';
            const messageId = `msg_${nanoid(12)}`;
            conversationRepository.insertMessage({
              id: messageId,
              conversationId: opts.conversationId,
              tenantId: opts.tenantId,
              role: 'assistant',
              content: blocked,
            });
            conversationRepository.incrementMessageCount(opts.conversationId);
            tracer.finish(
              ctx.traceId,
              blocked,
              inputGuard.usage,
              Date.now() - startedAt,
              'error',
              'guardrail.input.blocked',
              modelName,
              opts.tenantId,
            );
            opts.onEvent({ type: 'token', delta: blocked });
            opts.onEvent({ type: 'error', code: 42201, message: blocked });
            spanFailed = true;
            rootSpan.finish({ error: 'guardrail.input.blocked' });
            return;
          }
          const safeInput = inputGuard.text;
          totalGuardUsage.promptTokens += inputGuard.usage.promptTokens;
          totalGuardUsage.completionTokens += inputGuard.usage.completionTokens;

          const messages = contextBuilder.build(opts.agent, opts.conversationId, safeInput);
          const allowedTools = parseAllowedTools(opts.agent);
          const tools = toolRegistry.schemas(allowedTools);

          // RAG：调用前检索，结果注入 Prompt 并向前端流式发出引用
          const ragConfig = parseRagConfig(opts.agent);
          const ragContext: RagContextItem[] = [];
          const citations: Array<{
            chunkId: string;
            docName: string;
            snippet: string;
            score: number;
          }> = [];
          let lowConfidence = false;
          if (ragConfig.enabled) {
            const ragSpan = tracer.span('rag.retrieve', 'retrieval', Date.now() - startedAt, {
              knowledgeBaseIds: ragConfig.knowledgeBaseIds,
              topK: ragConfig.topK,
              query: safeInput,
            });
            for (const kbId of ragConfig.knowledgeBaseIds) {
              if (opts.signal.aborted) break;
              try {
                const result = await ragSpan.run(() =>
                  retrieveService.retrieve(safeInput, kbId, {
                    topK: ragConfig.topK,
                    threshold: ragConfig.threshold,
                  }),
                );
                if (result.lowConfidence) lowConfidence = true;
                for (const c of result.chunks) {
                  ragContext.push({
                    documentName: c.documentName,
                    heading: c.heading,
                    content: c.content,
                    snippet: c.snippet,
                  });
                  const citation = {
                    chunkId: c.chunkId,
                    docName: c.documentName,
                    snippet: c.snippet,
                    score: c.score,
                  };
                  citations.push(citation);
                  opts.onEvent({ type: 'citation', ...citation });
                }
              } catch (err) {
                console.warn(
                  '[rag] 检索失败，跳过该知识库:',
                  kbId,
                  err instanceof Error ? err.message : err,
                );
              }
            }
            ragSpan.finish({ output: { chunks: citations.length, lowConfidence } });
          }

          let finalContent = '';
          let totalUsage: Usage = { promptTokens: 0, completionTokens: 0 };
          let step = 0;

          while (step++ < config.maxReactSteps) {
            if (opts.signal.aborted) break;

            const llmSpan = tracer.span(`llm.call#${step}`, 'llm', Date.now() - startedAt, {
              step,
              model: opts.agent.model_name,
              toolCount: tools.length,
              ragChunks: ragContext.length,
            });
            const reply = await llmSpan.run(() =>
              llm.chat({
                systemPrompt: opts.agent.system_prompt,
                messages,
                tools,
                ragContext,
                model: modelName,
                temperature: opts.agent.temperature,
                onToken: (d) => opts.onEvent({ type: 'token', delta: d }),
                onThinking: (d) => opts.onEvent({ type: 'thinking', delta: d }),
                signal: opts.signal,
              }),
            );
            llmSpan.finish({
              tokenPrompt: reply.usage.promptTokens,
              tokenCompletion: reply.usage.completionTokens,
              output: {
                toolCalls: reply.toolCalls.map((c) => c.name),
                contentLength: reply.content.length,
              },
            });
            totalUsage.promptTokens += reply.usage.promptTokens;
            totalUsage.completionTokens += reply.usage.completionTokens;

            if (reply.toolCalls.length === 0) {
              finalContent = reply.content;
              break;
            }

            // 执行工具调用（经 ToolExecutor：白名单 → 校验 → 幂等 → 人工确认 → 超时 → 落库）
            for (const call of reply.toolCalls) {
              if (opts.signal.aborted) break;
              let args: Record<string, unknown> = {};
              try {
                args = JSON.parse(call.arguments || '{}');
              } catch {
                /* 参数解析失败交给校验器报错 */
              }

              // D13 工具越权检查：白名单 / 禁止工具 / 敏感工具升级
              const toolGuardSpan = tracer.span(
                `guardrail.tool/${call.name}`,
                'guardrail',
                Date.now() - startedAt,
                { toolName: call.name, allowedTools },
              );
              const toolGuard = await toolGuardSpan.run(() =>
                guardrailService.checkToolCall({
                  tenantId: opts.tenantId,
                  toolName: call.name,
                  allowedTools,
                  config: guardrailConfig,
                  conversationId: opts.conversationId,
                  traceId: ctx.traceId,
                  userId: opts.userId,
                }),
              );
              toolGuardSpan.finish({
                output: {
                  action: toolGuard.action,
                  matches: toolGuard.matches.map((m) => m.ruleName),
                },
              });
              for (const match of toolGuard.matches) {
                opts.onEvent({
                  type: 'guardrail',
                  stage: 'input',
                  action: match.action,
                  eventType: match.eventType,
                  ruleName: match.ruleName,
                  severity: match.severity,
                  message: String(match.detail.reason ?? `命中规则 ${match.ruleName}`),
                  matches: toolGuard.matches.length,
                });
              }
              if (!toolGuard.allowed) {
                const errorResult = {
                  error: `工具调用被安全策略拦截：${call.name}（${toolGuard.reason}）`,
                };
                opts.onEvent({
                  type: 'tool_call',
                  toolName: call.name,
                  arguments: args,
                  executionId: '',
                });
                opts.onEvent({
                  type: 'tool_result',
                  executionId: '',
                  result: errorResult,
                  status: 'blocked',
                });
                messages.push({ role: 'assistant', content: '' });
                messages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify(errorResult),
                });
                continue;
              }

              opts.onEvent({
                type: 'tool_call',
                toolName: call.name,
                arguments: args,
                executionId: '',
              });

              const exec = await toolExecutor.execute(call.name, args, {
                tenantId: opts.tenantId,
                conversationId: opts.conversationId,
                traceId: ctx.traceId,
                userId: opts.userId,
                allowedTools,
                signal: opts.signal,
                onEvent: opts.onEvent,
              });
              opts.onEvent({
                type: 'tool_result',
                executionId: exec.executionId,
                result: exec.result,
                status: exec.status,
              });

              // 把工具结果回填给下一轮 LLM
              messages.push({ role: 'assistant', content: '' });
              messages.push({
                role: 'tool',
                tool_call_id: call.id,
                content: JSON.stringify(exec.result),
              });
            }
          }

          if (!finalContent) {
            finalContent = '抱歉，处理过程超出了最大步数限制，请简化问题或转人工客服。';
            opts.onEvent({ type: 'token', delta: finalContent });
          }

          // 低置信度：给出转人工提示（同时补发 token，保证前端展示与落库一致）
          if (lowConfidence && citations.length > 0) {
            const warning = '\n\n⚠️ 知识库匹配度较低，以上回答仅供参考，建议联系人工客服核实。';
            finalContent += warning;
            opts.onEvent({ type: 'token', delta: warning });
          }

          // D13 输出护栏：对最终回答做 PII / 敏感词 / 数据泄露双向检查
          const outputGuardSpan = tracer.span(
            'guardrail.output',
            'guardrail',
            Date.now() - startedAt,
            {
              stage: 'output',
              length: finalContent.length,
            },
          );
          const outputGuard = await outputGuardSpan.run(() =>
            guardrailService.check({
              tenantId: opts.tenantId,
              text: finalContent,
              stage: 'output',
              config: guardrailConfig,
              conversationId: opts.conversationId,
              traceId: ctx.traceId,
              userId: opts.userId,
              signal: opts.signal,
            }),
          );
          outputGuardSpan.finish({
            output: {
              action: outputGuard.action,
              matches: outputGuard.matches.map((m) => m.ruleName),
            },
          });
          totalGuardUsage.promptTokens += outputGuard.usage.promptTokens;
          totalGuardUsage.completionTokens += outputGuard.usage.completionTokens;

          if (outputGuard.matches.length) {
            for (const match of outputGuard.matches) {
              opts.onEvent({
                type: 'guardrail',
                stage: 'output',
                action: match.action,
                eventType: match.eventType,
                ruleName: match.ruleName,
                severity: match.severity,
                message: match.detail.reason
                  ? String(match.detail.reason)
                  : `命中规则 ${match.ruleName}`,
                matches: outputGuard.matches.length,
              });
            }
          }
          if (!outputGuard.allowed) {
            finalContent = '抱歉，本次回答触发了内容安全策略，已停止输出并转人工处理。';
            const reviewId = reviewService.create({
              tenantId: opts.tenantId,
              conversationId: opts.conversationId,
              traceId: ctx.traceId,
              type: 'manual_handover',
              riskLevel: 'high',
              title: '输出安全拦截 · 转人工',
              payload: {
                rules: outputGuard.matches.map((m) => m.ruleName),
                originalLength: outputGuard.text.length,
              },
            });
            opts.onEvent({
              type: 'guardrail',
              stage: 'output',
              action: 'blocked',
              eventType: outputGuard.matches[0]?.eventType ?? 'sensitive_word',
              ruleName: 'output.blocked',
              severity: 'high',
              message: '回答未通过安全检查，已转人工处理',
              matches: outputGuard.matches.length,
              replacement: finalContent,
            });
            opts.onEvent({
              type: 'review_required',
              reviewId,
              reason: '输出触发内容安全策略',
              riskLevel: 'high',
            });
          } else if (outputGuard.action === 'sanitized' && outputGuard.text !== finalContent) {
            finalContent = outputGuard.text;
            opts.onEvent({
              type: 'guardrail',
              stage: 'output',
              action: 'sanitized',
              eventType: outputGuard.matches[0]?.eventType ?? 'pii',
              ruleName: 'output.sanitized',
              severity: 'medium',
              message: '输出内容已脱敏后展示',
              matches: outputGuard.matches.length,
              replacement: finalContent,
            });
          }

          totalUsage.promptTokens += totalGuardUsage.promptTokens;
          totalUsage.completionTokens += totalGuardUsage.completionTokens;

          // 落库消息（含引用溯源）
          const messageId = `msg_${nanoid(12)}`;
          conversationRepository.insertMessage({
            id: messageId,
            conversationId: opts.conversationId,
            tenantId: opts.tenantId,
            role: 'assistant',
            content: finalContent,
            citations: JSON.stringify(citations),
            tokenPrompt: totalUsage.promptTokens,
            tokenCompletion: totalUsage.completionTokens,
            latencyMs: Date.now() - startedAt,
          });
          conversationRepository.incrementMessageCount(opts.conversationId);

          // 异步生成会话摘要（不阻塞响应，失败静默）
          void summaryService.generateIfNeeded(opts.conversationId, opts.tenantId);

          const latencyMs = Date.now() - startedAt;
          const costCny = tracer.finish(
            ctx.traceId,
            finalContent,
            totalUsage,
            latencyMs,
            'success',
            undefined,
            modelName,
            opts.tenantId,
          );
          opts.onEvent({
            type: 'done',
            messageId,
            usage: totalUsage,
            cost: costCny,
            latencyMs,
            lowConfidence,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          spanFailed = true;
          rootSpan.finish({ error: msg });
          tracer.finish(
            ctx.traceId,
            '',
            { promptTokens: 0, completionTokens: 0 },
            Date.now() - startedAt,
            'error',
            msg,
            modelName,
            opts.tenantId,
          );
          opts.onEvent({ type: 'error', code: 50001, message: msg });
        }
      });
      if (!spanFailed) rootSpan.finish({ output: { completed: true } });
    });
  }
}

export const agentRuntime = new AgentRuntime();
