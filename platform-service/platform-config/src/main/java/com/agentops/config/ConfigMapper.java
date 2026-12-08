package com.agentops.config;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;

@Mapper
public interface ConfigMapper extends BaseMapper<AgentConfig> {

    @Select("SELECT * FROM agent_configs WHERE config_key = #{key} AND enabled = 1 ORDER BY version DESC LIMIT 1")
    AgentConfig findActive(@Param("key") String key);
}
