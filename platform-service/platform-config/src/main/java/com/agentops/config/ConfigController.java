package com.agentops.config;

import java.util.List;
import java.util.Map;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.agentops.common.BizException;
import com.agentops.common.R;

@RestController
@RequestMapping("/api/v1/config")
public class ConfigController {

    private static final List<String> ALLOWED = List.of("agent", "prompt", "guardrail");

    private final ConfigMapper mapper;

    public ConfigController(ConfigMapper mapper) {
        this.mapper = mapper;
    }

    @GetMapping
    public R<AgentConfig> get(@RequestParam String key) {
        String scope = key.split("\\.")[0];
        if (!ALLOWED.contains(scope)) throw BizException.forbidden("配置域不在白名单: " + scope);
        AgentConfig config = mapper.findActive(key);
        if (config == null) throw BizException.notFound("配置不存在: " + key);
        return R.ok(config);
    }

    @GetMapping("/scopes")
    public R<Map<String, Object>> scopes() {
        return R.ok(Map.of("allowed", ALLOWED, "source", "MySQL / agent_configs"));
    }
}
