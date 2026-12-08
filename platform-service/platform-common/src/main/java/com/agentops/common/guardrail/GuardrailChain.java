package com.agentops.common.guardrail;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** 责任链：按 order 排序，block 短路，mask 把改写后的 input 传给后续规则。 */
public class GuardrailChain {

    private final List<GuardrailRule> rules;

    public GuardrailChain(List<GuardrailRule> rules) {
        this.rules = new ArrayList<>(rules);
        this.rules.sort(Comparator.comparingInt(GuardrailRule::order));
    }

    public static GuardrailChain defaults() {
        return new GuardrailChain(List.of(
                new PromptInjectionRule(), new PiiMaskRule(),
                new DfaSensitiveWordRule(), new DataLeakRule(), new ToolAclRule()));
    }

    public RuleResult check(GuardContext ctx) {
        RuleResult lastMask = null;
        for (GuardrailRule rule : rules) {
            RuleResult result = rule.check(ctx);
            if (!result.pass()) return result;
            if ("mask".equals(result.action()) && result.content() != null) {
                ctx.setInput(result.content());
                lastMask = result; // 累积脱敏动作，不能被后续规则的 pass 覆盖
            }
        }
        return lastMask != null ? lastMask : RuleResult.pass("chain");
    }

    public List<String> ruleNames() {
        return rules.stream().map(GuardrailRule::name).toList();
    }
}
