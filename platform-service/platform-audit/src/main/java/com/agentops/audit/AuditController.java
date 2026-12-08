package com.agentops.audit;

import java.util.List;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.agentops.common.R;

@RestController
@RequestMapping("/api/v1/audit")
public class AuditController {

    private final AuditMapper mapper;

    public AuditController(AuditMapper mapper) {
        this.mapper = mapper;
    }

    @GetMapping("/logs")
    public R<List<AuditLog>> logs(@RequestParam(required = false) String actor,
            @RequestParam(defaultValue = "100") int limit) {
        QueryWrapper<AuditLog> q = new QueryWrapper<>();
        if (actor != null && !actor.isBlank()) q.eq("actor", actor);
        q.orderByDesc("created_at").last("LIMIT " + Math.min(limit, 500));
        return R.ok(mapper.selectList(q));
    }
}
