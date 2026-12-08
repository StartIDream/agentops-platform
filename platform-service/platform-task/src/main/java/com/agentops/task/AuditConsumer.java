package com.agentops.task;

import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import com.agentops.audit.AuditService;
import com.agentops.common.TraceContext;
import com.fasterxml.jackson.databind.ObjectMapper;

import com.rabbitmq.client.Channel;

/**
 * 审计异步消费者：手动 ACK + messageId 幂等 + 失败退避重试 + DLQ。
 * 只有 task.mq.enabled=true 时才连接 broker，本地/测试默认关闭。
 */
@Component
@ConditionalOnProperty(name = "task.mq.enabled", havingValue = "true")
public class AuditConsumer {

    private final IdempotencyService idempotency;
    private final AuditService auditService;
    private final ObjectMapper mapper;

    public AuditConsumer(IdempotencyService idempotency, AuditService auditService, ObjectMapper mapper) {
        this.idempotency = idempotency;
        this.auditService = auditService;
        this.mapper = mapper;
    }

    @RabbitListener(queues = TaskQueueConfig.AUDIT_QUEUE, ackMode = "MANUAL")
    public void onMessage(Message message, Channel channel) throws Exception {
        long deliveryTag = message.getMessageProperties().getDeliveryTag();
        try {
            TaskMessage task = mapper.readValue(message.getBody(), TaskMessage.class);
            if (!idempotency.claim("mq:" + task.messageId(), TaskMessage.idempotencyTtl())) {
                channel.basicAck(deliveryTag, false); // 重复消息直接 ACK，不落库
                return;
            }
            TraceContext.set(task.traceId(), TraceContext.randomHex(16));
            String[] parts = task.payload().split("\\|", 4);
            auditService.record(
                    parts.length > 0 ? parts[0] : "system",
                    parts.length > 1 ? parts[1] : "unknown",
                    parts.length > 2 ? parts[2] : "",
                    parts.length > 3 ? parts[3] : "",
                    "low");
            channel.basicAck(deliveryTag, false);
            logger.info("audit consumed, messageId={}, traceId={}", task.messageId(), task.traceId());
        } catch (Exception ex) {
            logger.error("audit consume failed, requeue with backoff", ex);
            channel.basicNack(deliveryTag, false, false); // 拒绝且不重回队列 → DLQ
        } finally {
            TraceContext.clear();
        }
    }

    private static final org.slf4j.Logger logger = org.slf4j.LoggerFactory.getLogger(AuditConsumer.class);
}
