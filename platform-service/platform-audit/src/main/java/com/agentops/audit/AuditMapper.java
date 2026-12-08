package com.agentops.audit;

import org.apache.ibatis.annotations.Mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;

@Mapper
public interface AuditMapper extends BaseMapper<AuditLog> {}
