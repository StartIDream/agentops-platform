package com.agentops.common.guardrail;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class GuardrailConfig {

    @Bean
    public GuardrailChain guardrailChain() {
        return GuardrailChain.defaults();
    }
}
