package com.agentops.common.engine;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

@Component
public class LangGraphEngineStrategy implements EngineStrategy {

    private final String baseUrl;
    private final RestClient client;

    public LangGraphEngineStrategy(
            @Value("${ai.service.url:http://127.0.0.1:8000}") String baseUrl,
            RestClient.Builder builder) {
        this.baseUrl = baseUrl;
        this.client = builder.baseUrl(baseUrl).build();
    }

    @Override public String name() { return "langgraph"; }
    @Override public String chatPath() { return baseUrl + "/v1/chat/stream"; }

    @Override
    public boolean healthCheck() {
        try {
            return client.get().uri("/v1/health").retrieve().toBodilessEntity().getStatusCode().is2xxSuccessful();
        } catch (Exception ex) {
            return false;
        }
    }
}
