package com.agentops.auth;

import java.io.IOException;

import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import com.agentops.common.TraceContext;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/** Bearer JWT 与 ak_ API Key 双分支鉴权，与 Node middleware/auth.ts 语义一致。 */
@Component
public class AuthFilter extends OncePerRequestFilter {

    private final JwtTokenService jwt;

    public AuthFilter(JwtTokenService jwt) {
        this.jwt = jwt;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        return path.equals("/health") || path.startsWith("/actuator")
                || path.equals("/api/v1/auth/login") || path.startsWith("/api/v1/internal");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (header == null || header.isBlank()) {
            reject(response, "缺少 Authorization");
            return;
        }
        try {
            if (header.startsWith("Bearer ak_")) {
                String raw = header.substring(7);
                if (!ApiKeyService.validFormat(raw)) {
                    reject(response, "API Key 格式非法");
                    return;
                }
                request.setAttribute("authType", "api_key");
                request.setAttribute("apiKeyHash", ApiKeyService.sha256(raw));
            } else if (header.startsWith("Bearer ")) {
                String token = header.substring(7);
                request.setAttribute("authType", "jwt");
                request.setAttribute("username", jwt.username(token));
                request.setAttribute("role", jwt.role(token));
            } else {
                reject(response, "不支持的鉴权类型");
                return;
            }
            chain.doFilter(request, response);
        } catch (Exception ex) {
            reject(response, "鉴权失败：" + ex.getClass().getSimpleName());
        }
    }

    private void reject(HttpServletResponse response, String message) throws IOException {
        response.setStatus(401);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write(
                "{\"code\":401,\"message\":\"" + message + "\",\"data\":null,\"traceId\":\""
                        + TraceContext.getTraceId() + "\"}");
    }
}
