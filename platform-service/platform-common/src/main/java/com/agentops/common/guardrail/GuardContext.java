package com.agentops.common.guardrail;

import java.util.HashMap;
import java.util.Map;

/** 护栏上下文：可变的 input 让 PII 脱敏规则的结果能被后续规则看到。 */
public class GuardContext {

    private String input;
    private final String tenantId;
    private final String role;
    private final Map<String, Object> attributes = new HashMap<>();

    public GuardContext(String input, String tenantId, String role) {
        this.input = input;
        this.tenantId = tenantId;
        this.role = role;
    }

    public String getInput() { return input; }
    public void setInput(String input) { this.input = input; }
    public String getTenantId() { return tenantId; }
    public String getRole() { return role; }
    public Map<String, Object> getAttributes() { return attributes; }
    public Object get(String key) { return attributes.get(key); }
    public GuardContext put(String key, Object value) { attributes.put(key, value); return this; }
}
