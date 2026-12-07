import { EventEmitter } from 'node:events';
import { nanoid } from 'nanoid';
import { config } from '../../config/index.js';
import { governanceRepository } from '../../db/repositories/GovernanceRepository.js';

export type ReviewDecision = 'approved' | 'rejected';

export interface ReviewRecord {
  id: string;
  tenant_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  type: string;
  risk_level: string;
  title: string | null;
  payload: string;
  conversation_id: string | null;
  message_id: string | null;
  trace_id: string | null;
}

/**
 * 人工确认服务：敏感工具调用时暂停，等待审批后继续。
 * 用 EventEmitter 按 reviewId 广播决策，调用方 awaitDecision 挂起。
 */
export class ReviewService extends EventEmitter {
  /** 创建待确认记录并返回 reviewId */
  create(input: {
    tenantId: string;
    conversationId?: string | null;
    messageId?: string | null;
    traceId?: string | null;
    type: 'tool_confirm' | 'low_confidence' | 'manual_handover';
    riskLevel: 'low' | 'medium' | 'high';
    title: string;
    payload: unknown;
  }): string {
    const id = `rv_${nanoid(12)}`;
    governanceRepository.createReview({
      id,
      tenantId: input.tenantId,
      conversationId: input.conversationId ?? null,
      messageId: input.messageId ?? null,
      traceId: input.traceId ?? null,
      type: input.type,
      riskLevel: input.riskLevel,
      title: input.title,
      payload: JSON.stringify(input.payload),
    });
    return id;
  }

  /** 等待决策，超时自动拒绝并置为 expired */
  async awaitDecision(reviewId: string, signal?: AbortSignal): Promise<ReviewDecision> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (decision: ReviewDecision) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.off(`decision:${reviewId}`, onDecision);
        signal?.removeEventListener('abort', onAbort);
        resolve(decision);
      };
      const onDecision = (d: ReviewDecision) => finish(d);
      const onAbort = () => finish('rejected');

      const timer = setTimeout(() => {
        governanceRepository.expireReview(reviewId);
        finish('rejected');
      }, config.toolTimeoutMs /* 复用配置，默认 10s；演示用 */);

      this.once(`decision:${reviewId}`, onDecision);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** 审批：批准或拒绝，唤醒等待中的请求 */
  decide(reviewId: string, decision: ReviewDecision, reviewerId?: string, note?: string): boolean {
    const record = governanceRepository.getPendingReview(reviewId);
    if (!record) return false;
    governanceRepository.decideReview(reviewId, decision, reviewerId ?? null, note);
    this.emit(`decision:${reviewId}`, decision);
    return true;
  }

  list(tenantId: string, status = 'pending'): ReviewRecord[] {
    return governanceRepository.listReviews(tenantId, status);
  }

  get(reviewId: string, tenantId: string): ReviewRecord | undefined {
    return governanceRepository.getReview(reviewId, tenantId);
  }
}

export const reviewService = new ReviewService();
