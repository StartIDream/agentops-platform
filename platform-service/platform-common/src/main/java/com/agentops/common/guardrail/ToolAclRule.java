package com.agentops.common.guardrail;

import java.util.Map;
import java.util.Set;

/** 规则 5：工具越权——按角色限制可执行工具，对应 agents.guardrail_config。 */
public class ToolAclRule implements GuardrailRule {

    private static final Map<String, Set<String>> ALLOWED = Map.of(
            "admin", Set.of("query_order", "refund", "query_knowledge", "export_report"),
            "agent", Set.of("query_order", "query_knowledge"),
            "guest", Set.of("query_knowledge"));

    @Override public String name() { return "tool_acl"; }
    @Override public int order() { return 50; }

    @Override
    public RuleResult check(GuardContext ctx) {
        Object tool = ctx.get("tool");
        if (tool == null) return RuleResult.pass(name());
        String toolName = String.valueOf(tool);
        String role = ctx.getRole() == null ? "guest" : ctx.getRole();
        Set<String> allowed = ALLOWED.getOrDefault(role, Set.of());
        if (!allowed.contains(toolName)) {
            return RuleResult.block(name(), "角色 " + role + " 无权调用工具 " + toolName);
        }
        return RuleResult.pass(name());
    }
}
