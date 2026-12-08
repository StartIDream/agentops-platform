package com.agentops.gateway;

import java.util.Map;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import com.agentops.common.R;
import com.agentops.common.engine.EngineRouter;

@RestController
public class HealthController {

    private final EngineRouter engineRouter;

    public HealthController(EngineRouter engineRouter) {
        this.engineRouter = engineRouter;
    }

    @GetMapping("/health")
    public R<Map<String, Object>> health() {
        return R.ok(Map.of(
                "status", "ok",
                "service", "platform-service",
                "engine", engineRouter.current().name(),
                "availableEngines", engineRouter.available()));
    }
}
