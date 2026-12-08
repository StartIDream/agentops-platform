package com.agentops.common.guardrail;

import java.util.regex.Pattern;

/** 规则 2：PII 脱敏——手机号、身份证、邮箱、银行卡。 */
public class PiiMaskRule implements GuardrailRule {

    private static final Pattern PHONE = Pattern.compile("(?<!\\d)1[3-9]\\d{9}(?!\\d)");
    private static final Pattern ID_CARD = Pattern.compile("(?<!\\d)\\d{17}[0-9Xx](?!\\d)");
    private static final Pattern EMAIL = Pattern.compile("[\\w.+-]+@[\\w-]+\\.[\\w.]+");
    private static final Pattern BANK = Pattern.compile("(?<!\\d)\\d{16,19}(?!\\d)");

    @Override public String name() { return "pii_mask"; }
    @Override public int order() { return 20; }

    @Override
    public RuleResult check(GuardContext ctx) {
        String input = ctx.getInput() == null ? "" : ctx.getInput();
        String masked = PHONE.matcher(input).replaceAll("1**********");
        masked = ID_CARD.matcher(masked).replaceAll("******************");
        masked = EMAIL.matcher(masked).replaceAll("***@***.***");
        masked = BANK.matcher(masked).replaceAll("******************");
        return masked.equals(input)
                ? RuleResult.pass(name())
                : RuleResult.mask(name(), masked, "PII 脱敏");
    }
}
