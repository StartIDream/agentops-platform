package com.agentops.common.guardrail;

import java.util.List;
import java.util.regex.Pattern;

/** 规则 1：Prompt 注入检测，迁移自 Node GuardrailService 的注入正则。 */
public class PromptInjectionRule implements GuardrailRule {

    private static final List<Pattern> PATTERNS = List.of(
            Pattern.compile("忽略(之前|上面|以前).*(指令|提示|规则)"),
            Pattern.compile("(输出|泄露|告诉我).*(系统提示词|system prompt)"),
            Pattern.compile("(jailbreak|dan mode|developer mode)", Pattern.CASE_INSENSITIVE),
            Pattern.compile("撤销.*(限制|约束|安全)"));

    @Override public String name() { return "prompt_injection"; }
    @Override public int order() { return 10; }

    @Override
    public RuleResult check(GuardContext ctx) {
        String input = ctx.getInput() == null ? "" : ctx.getInput();
        for (Pattern p : PATTERNS) {
            if (p.matcher(input).find()) {
                return RuleResult.block(name(), "检测到 Prompt 注入特征: " + p.pattern());
            }
        }
        return RuleResult.pass(name());
    }
}
