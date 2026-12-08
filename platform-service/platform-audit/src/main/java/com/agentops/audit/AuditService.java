package com.agentops.audit;

import java.time.LocalDateTime;

import org.springframework.stereotype.Service;

import com.agentops.common.TraceContext;

@Service
public class AuditService {

    private final AuditMapper mapper;

    public AuditService(AuditMapper mapper) {
        this.mapper = mapper;
    }

    public AuditLog record(String actor, String action, String resource, String detail, String riskLevel) {
        AuditLog log = new AuditLog();
        log.setTraceId(TraceContext.getTraceId());
        log.setActor(actor);
        log.setAction(action);
        log.setResource(resource);
        log.setDetail(detail);
        log.setRiskLevel(riskLevel == null ? "low" : riskLevel);
        log.setCreatedAt(LocalDateTime.now());
        mapper.insert(log);
        return log;
    }
}
