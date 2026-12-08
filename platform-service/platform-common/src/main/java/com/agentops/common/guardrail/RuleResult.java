package com.agentops.common.guardrail;

/** pass=放行；mask=改写后放行；block=拦截。 */
public record RuleResult(boolean pass, String action, String content, String ruleName, String reason) {

    public static RuleResult pass(String ruleName) {
        return new RuleResult(true, "pass", null, ruleName, null);
    }

    public static RuleResult mask(String ruleName, String content, String reason) {
        return new RuleResult(true, "mask", content, ruleName, reason);
    }

    public static RuleResult block(String ruleName, String reason) {
        return new RuleResult(false, "block", null, ruleName, reason);
    }
}
