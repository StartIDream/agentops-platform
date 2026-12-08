package com.agentops.common.guardrail;

/** 责任链节点：对应现有 GuardrailService.ts 的一条规则，可独立单测与开关。 */
public interface GuardrailRule {

    String name();

    /** 数字越小越先执行。 */
    default int order() { return 100; }

    RuleResult check(GuardContext ctx);
}
