package com.agentops.common.engine;

import java.util.List;

import org.springframework.stereotype.Service;

/** 运行时按配置选择引擎；未命中时回退 node，保证演示站点不中断。 */
@Service
public class EngineRouter {

    private final List<EngineStrategy> strategies;
    private final String configured;

    public EngineRouter(List<EngineStrategy> strategies,
            @org.springframework.beans.factory.annotation.Value("${agent.engine:node}") String configured) {
        this.strategies = strategies;
        this.configured = configured;
    }

    public EngineStrategy current() {
        return strategies.stream()
                .filter(s -> s.name().equalsIgnoreCase(configured))
                .findFirst()
                .orElseGet(() -> strategies.stream()
                        .filter(s -> "node".equalsIgnoreCase(s.name()))
                        .findFirst()
                        .orElseThrow(() -> new IllegalStateException("no engine strategy registered")));
    }

    public List<String> available() {
        return strategies.stream().map(EngineStrategy::name).toList();
    }
}
