package com.agentops.common.guardrail;

import java.util.Set;

/** 规则 3：DFA 敏感词——生产可换成真正的 DFA 树，这里用集合演示可插拔规则。 */
public class DfaSensitiveWordRule implements GuardrailRule {

    private static final Set<String> WORDS = Set.of("赌博", "毒品", "违禁品");

    @Override public String name() { return "dfa_sensitive_word"; }
    @Override public int order() { return 30; }

    @Override
    public RuleResult check(GuardContext ctx) {
        String input = ctx.getInput() == null ? "" : ctx.getInput();
        for (String word : WORDS) {
            if (input.contains(word)) {
                return RuleResult.block(name(), "命中敏感词: " + word);
            }
        }
        return RuleResult.pass(name());
    }
}
