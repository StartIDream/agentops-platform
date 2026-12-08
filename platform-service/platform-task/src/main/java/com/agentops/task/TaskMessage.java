package com.agentops.task;

import java.time.Duration;

/** 消息体：messageId 用于幂等去重，retryCount 用于退避重试。 */
public record TaskMessage(
        String messageId,
        String type,
        String payload,
        String traceId,
        int retryCount) {

    private static final Duration IDEMPOTENCY_TTL = Duration.ofMinutes(10);

    public static Duration idempotencyTtl() {
        return IDEMPOTENCY_TTL;
    }

    public TaskMessage retry() {
        return new TaskMessage(messageId, type, payload, traceId, retryCount + 1);
    }
}
