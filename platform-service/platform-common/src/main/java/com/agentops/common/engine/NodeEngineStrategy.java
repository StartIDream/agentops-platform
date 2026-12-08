package com.agentops.common.engine;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class NodeEngineStrategy implements EngineStrategy {

    private final String baseUrl;

    public NodeEngineStrategy(@Value("${node.service.url:http://127.0.0.1:3000}") String baseUrl) {
        this.baseUrl = baseUrl;
    }

    @Override public String name() { return "node"; }
    @Override public String chatPath() { return baseUrl + "/api/v1/conversations/{id}/chat"; }
    @Override public boolean healthCheck() { return true; } // Node 服务在独立容器，网关不主动探测
}
