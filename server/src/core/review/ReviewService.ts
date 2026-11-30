import { EventEmitter } from 'node:events';
import { nanoid } from 'nanoid';
import { db } from '../../db/client.js';
import { config } from '../../config/index.js';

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
    db.prepare(`INSERT INTO review_queue
      (id, tenant_id, conversation_id, message_id, trace_id, type, risk_level, title, payload, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now'))`)
      .run(id, input.tenantId, input.conversationId ?? null, input.messageId ?? null,
        input.traceId ?? null, input.type, input.riskLevel, input.title, JSON.stringify(input.payload));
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
        db.prepare("UPDATE review_queue SET status = 'expired', resolved_at = datetime('now') WHERE id = ? AND status = 'pending'")
          .run(reviewId);
        finish('rejected');
      }, config.toolTimeoutMs /* 复用配置，默认 10s；演示用 */);

      this.once(`decision:${reviewId}`, onDecision);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** 审批：批准或拒绝，唤醒等待中的请求 */
  decide(reviewId: string, decision: ReviewDecision, reviewerId?: string, note?: string): boolean {
    const record = db.prepare("SELECT * FROM review_queue WHERE id = ? AND status = 'pending'").get(reviewId) as ReviewRecord | undefined;
    if (!record) return false;
    db.prepare(`UPDATE review_queue SET status = ?, reviewer_id = ?, review_note = ?, resolved_at = datetime('now') WHERE id = ?`)
      .run(decision, reviewerId ?? null, note ?? null, reviewId);
    this.emit(`decision:${reviewId}`, decision);
    return true;
  }

  list(tenantId: string, status = 'pending'): ReviewRecord[] {
    return db.prepare('SELECT * FROM review_queue WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC')
      .all(tenantId, status) as ReviewRecord[];
  }

  get(reviewId: string, tenantId: string): ReviewRecord | undefined {
    return db.prepare('SELECT * FROM review_queue WHERE id = ? AND tenant_id = ?').get(reviewId, tenantId) as ReviewRecord | undefined;
  }
}

export const reviewService = new ReviewService();
