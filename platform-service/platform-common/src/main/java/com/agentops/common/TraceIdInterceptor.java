package com.agentops.common;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

/** 每个请求注入 W3C traceparent：上游有则续接，无则新生成，并把 traceparent 写回响应头。 */
@Component
public class TraceIdInterceptor implements HandlerInterceptor {

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        String[] ids = TraceContext.ensure(request.getHeader("traceparent"));
        TraceContext.set(ids[0], ids[1]);
        response.setHeader("traceparent", TraceContext.traceparent(ids[0], ids[1]));
        response.setHeader("X-Trace-Id", ids[0]);
        return true;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception ex) {
        TraceContext.clear();
    }
}
