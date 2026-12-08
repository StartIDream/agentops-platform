package com.agentops.common;

import java.security.SecureRandom;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.slf4j.MDC;

/** W3C traceparent 工具：Java 网关注入 / Node 透传 / Python 继续，三段共用同一 TraceId。 */
public final class TraceContext {

    private static final String TRACE_ID = "traceId";
    private static final String SPAN_ID = "spanId";
    private static final Pattern TRACEPARENT =
            Pattern.compile("^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$", Pattern.CASE_INSENSITIVE);
    private static final SecureRandom RANDOM = new SecureRandom();

    private TraceContext() {}

    public static void set(String traceId, String spanId) {
        MDC.put(TRACE_ID, traceId);
        MDC.put(SPAN_ID, spanId);
    }

    public static String getTraceId() {
        return MDC.get(TRACE_ID);
    }

    public static String getSpanId() {
        return MDC.get(SPAN_ID);
    }

    public static void clear() {
        MDC.remove(TRACE_ID);
        MDC.remove(SPAN_ID);
    }

    /** 解析 W3C traceparent，返回 [traceId, spanId]；未采样或非法返回 null。 */
    public static String[] parse(String header) {
        if (header == null || header.isBlank()) return null;
        Matcher m = TRACEPARENT.matcher(header.trim());
        if (!m.matches()) return null;
        if ("00".equalsIgnoreCase(m.group(3))) return null; // 未采样
        return new String[] {m.group(1).toLowerCase(), m.group(2).toLowerCase()};
    }

    /** 从上游 header 或本地生成一组 traceId/spanId。 */
    public static String[] ensure(String header) {
        String[] parsed = parse(header);
        if (parsed != null) return parsed;
        return new String[] {randomHex(32), randomHex(16)};
    }

    public static String traceparent(String traceId, String spanId) {
        return "00-" + traceId + "-" + spanId + "-01";
    }

    public static String randomHex(int length) {
        byte[] bytes = new byte[length / 2];
        RANDOM.nextBytes(bytes);
        StringBuilder sb = new StringBuilder(length);
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
