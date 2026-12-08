package com.agentops.common.guardrail;

import java.util.regex.Pattern;

/** 规则 4：输出泄露检测——系统提示词片段、密钥、内部路径。 */
public class DataLeakRule implements GuardrailRule {

    private static final Pattern SECRET = Pattern.compile("sk-[A-Za-z0-9]{16,}");
    private static final Pattern INTERNAL = Pattern.compile("(/home/|C:\\\\Users\\\\|/etc/passwd)");

    @Override public String name() { return "data_leak"; }
    @Override public int order() { return 40; }

    @Override
    public RuleResult check(GuardContext ctx) {
        String input = ctx.getInput() == null ? "" : ctx.getInput();
        if (SECRET.matcher(input).find() || INTERNAL.matcher(input).find()) {
            return RuleResult.block(name(), "输出包含敏感信息（密钥或内部路径）");
        }
        return RuleResult.pass(name());
    }
}
