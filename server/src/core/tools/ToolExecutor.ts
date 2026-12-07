import { createHash } from 'node:crypto';
import { nanoid } from 'nanoid';
import { config } from '../../config/index.js';
import { governanceRepository } from '../../db/repositories/GovernanceRepository.js';
import type { StreamEvent } from '../../types/index.js';
import { reviewService } from '../review/ReviewService.js';
import { tracer } from '../trace/Tracer.js';
import { toolRegistry, type RegisteredTool } from './ToolRegistry.js';
import { validateArgs, ValidationError } from './ToolValidator.js';

export interface ExecuteContext {
  tenantId: string;
  conversationId: string;
  traceId: string;
  userId: string | null;
  /** Agent 工具白名单（tools_config 解析出的工具名数组），空数组表示不限制 */
  allowedTools: string[];
  signal: AbortSignal;
  onEvent: (e: StreamEvent) => void;
}

export interface ExecuteResult {
  executionId: string;
  toolName: string;
  status: 'success' | 'failed' | 'rejected' | 'timeout' | 'cached';
  result: unknown;
  fromCache?: boolean;
}

export class ToolExecutor {
  async execute(
    toolName: string,
    rawArgs: Record<string, unknown>,
    ctx: ExecuteContext,
  ): Promise<ExecuteResult> {
    const executionId = `te_${nanoid(10)}`;
    // Span 覆盖全部工具尝试（含被拦截/拒绝），便于 Trace 完整回放
    const toolSpan = tracer.span(`tool.${toolName}`, 'tool', 0, {
      arguments: rawArgs,
      executionId,
    });

    // 1) 白名单检查
    if (ctx.allowedTools.length > 0 && !ctx.allowedTools.includes(toolName)) {
      toolSpan.finish({ error: '工具越权' });
      return this.persistAndReturn(
        executionId,
        toolName,
        rawArgs,
        ctx,
        'failed',
        { error: `工具 ${toolName} 不在当前 Agent 的允许列表中` },
        '工具越权',
      );
    }

    // 2) 工具存在性
    const tool = toolRegistry.get(toolName);
    if (!tool) {
      toolSpan.finish({ error: '工具不存在' });
      return this.persistAndReturn(
        executionId,
        toolName,
        rawArgs,
        ctx,
        'failed',
        { error: `工具不存在: ${toolName}` },
        '工具不存在',
      );
    }

    // 3) 参数校验
    try {
      validateArgs(rawArgs, tool.parameters as never);
    } catch (err) {
      const msg = err instanceof ValidationError ? err.message : String(err);
      toolSpan.finish({ error: msg });
      return this.persistAndReturn(
        executionId,
        toolName,
        rawArgs,
        ctx,
        'failed',
        { error: `参数校验失败: ${msg}` },
        msg,
      );
    }

    // 4) 幂等检查：同会话 + 同工具 + 同参数，30 秒内返回缓存结果
    const idempotencyKey = createHash('sha256')
      .update(`${ctx.conversationId}:${toolName}:${JSON.stringify(rawArgs)}`)
      .digest('hex');
    const cached = governanceRepository.findCachedToolExecution(
      ctx.tenantId,
      toolName,
      idempotencyKey,
    );
    if (cached) {
      const result = JSON.parse(cached.result);
      toolSpan.finish({ output: { cached: true, result } });
      return this.persistAndReturn(
        executionId,
        toolName,
        rawArgs,
        ctx,
        'cached',
        result,
        undefined,
        idempotencyKey,
      );
    }

    // 5) 敏感操作人工确认
    if (tool.requireConfirmation) {
      const reviewId = reviewService.create({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        traceId: ctx.traceId,
        type: 'tool_confirm',
        riskLevel: 'high',
        title: `敏感操作确认：${tool.displayName ?? toolName}`,
        payload: { toolName, arguments: rawArgs, executionId },
      });
      ctx.onEvent({
        type: 'review_required',
        reviewId,
        reason: `${tool.displayName ?? toolName} 属于敏感操作，需要人工确认`,
        riskLevel: 'high',
      });
      const decision = await reviewService.awaitDecision(reviewId, ctx.signal);
      if (decision !== 'approved') {
        toolSpan.finish({ error: `人工确认未通过: ${decision}` });
        return this.persistAndReturn(
          executionId,
          toolName,
          rawArgs,
          ctx,
          'rejected',
          { error: '操作已被拒绝或超时', reviewId },
          undefined,
          idempotencyKey,
        );
      }
    }

    // 6) 超时控制 + 执行
    try {
      const result = await this.withTimeout(tool, rawArgs, ctx.signal);
      toolSpan.finish({ output: result });
      return this.persistAndReturn(
        executionId,
        toolName,
        rawArgs,
        ctx,
        'success',
        result,
        undefined,
        idempotencyKey,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('超时') ? 'timeout' : 'failed';
      toolSpan.finish({ error: msg });
      return this.persistAndReturn(
        executionId,
        toolName,
        rawArgs,
        ctx,
        status,
        { error: msg },
        msg,
        idempotencyKey,
      );
    }
  }

  private async withTimeout(
    tool: RegisteredTool,
    args: Record<string, unknown>,
    outerSignal: AbortSignal,
  ): Promise<unknown> {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    outerSignal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), config.toolTimeoutMs);
    try {
      return await tool.run(args, controller.signal);
    } catch (err) {
      if (controller.signal.aborted && !outerSignal.aborted)
        throw new Error(`工具执行超时（${config.toolTimeoutMs}ms）`);
      throw err;
    } finally {
      clearTimeout(timer);
      outerSignal.removeEventListener('abort', onAbort);
    }
  }

  private persistAndReturn(
    executionId: string,
    toolName: string,
    args: Record<string, unknown>,
    ctx: ExecuteContext,
    status: ExecuteResult['status'],
    result: unknown,
    error?: string,
    idempotencyKey?: string,
  ): ExecuteResult {
    // 外键保护：测试台传入的 conversationId / traceId 可能不在主表中，置空避免约束失败
    const convExists = governanceRepository.conversationExists(ctx.conversationId);
    const traceExists = governanceRepository.traceExists(ctx.traceId);
    // cached 是应用态状态，数据库 CHECK 只允许 pending/success/failed/rejected/timeout，落库映射为 success
    const dbStatus = status === 'cached' ? 'success' : status;
    governanceRepository.insertToolExecution({
      id: executionId,
      tenantId: ctx.tenantId,
      conversationId: convExists ? ctx.conversationId : null,
      traceId: traceExists ? ctx.traceId : null,
      toolName,
      arguments: JSON.stringify(args),
      result: JSON.stringify(result),
      status: dbStatus,
      error: error ?? null,
      idempotencyKey: idempotencyKey ?? null,
    });
    return { executionId, toolName, status, result };
  }
}

export const toolExecutor = new ToolExecutor();
