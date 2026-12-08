package com.agentops.common;

/** 统一响应体：所有 Java 侧接口返回该结构，与 Node 侧 ok()/fail() 对齐。 */
public record R<T>(int code, String message, T data, String traceId) {

    public static <T> R<T> ok(T data) {
        return new R<>(0, "ok", data, TraceContext.getTraceId());
    }

    public static <T> R<T> fail(int code, String message) {
        return new R<>(code, message, null, TraceContext.getTraceId());
    }

    public static <T> R<T> of(int code, String message, T data) {
        return new R<>(code, message, data, TraceContext.getTraceId());
    }
}
