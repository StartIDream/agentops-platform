package com.agentops.task;

import org.springframework.amqp.core.Binding;
import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.DirectExchange;
import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.QueueBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** RabbitMQ 拓扑：主队列 + 死信队列（DLQ），失败消息进入 DLQ 而非丢失。 */
@Configuration
public class TaskQueueConfig {

    public static final String EXCHANGE = "agentops.task";
    public static final String AUDIT_QUEUE = "agentops.audit";
    public static final String EVAL_QUEUE = "agentops.eval";
    public static final String DLQ = "agentops.dlq";

    @Bean
    public DirectExchange taskExchange() {
        return new DirectExchange(EXCHANGE, true, false);
    }

    @Bean
    public Queue dlq() {
        return QueueBuilder.durable(DLQ).build();
    }

    @Bean
    public Binding dlqBinding(DirectExchange taskExchange) {
        return BindingBuilder.bind(dlq()).to(taskExchange).with("dlq");
    }

    @Bean
    public Queue auditQueue() {
        return QueueBuilder.durable(AUDIT_QUEUE)
                .withArgument("x-dead-letter-exchange", EXCHANGE)
                .withArgument("x-dead-letter-routing-key", "dlq")
                .build();
    }

    @Bean
    public Binding auditBinding(DirectExchange taskExchange) {
        return BindingBuilder.bind(auditQueue()).to(taskExchange).with("audit");
    }

    @Bean
    public Queue evalQueue() {
        return QueueBuilder.durable(EVAL_QUEUE)
                .withArgument("x-dead-letter-exchange", EXCHANGE)
                .withArgument("x-dead-letter-routing-key", "dlq")
                .build();
    }

    @Bean
    public Binding evalBinding(DirectExchange taskExchange) {
        return BindingBuilder.bind(evalQueue()).to(taskExchange).with("eval");
    }
}
