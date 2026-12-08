package com.agentops.gateway;

import org.mybatis.spring.annotation.MapperScan;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

import com.agentops.audit.AuditMapper;
import com.agentops.auth.UserMapper;
import com.agentops.config.ConfigMapper;

/** Java 业务底座：统一网关 + 认证 + 配置 + 审计 + 异步任务。 */
@SpringBootApplication(scanBasePackages = "com.agentops")
@ConfigurationPropertiesScan(basePackages = "com.agentops")
@MapperScan(basePackageClasses = {UserMapper.class, ConfigMapper.class, AuditMapper.class})
public class PlatformApplication {

    public static void main(String[] args) {
        SpringApplication.run(PlatformApplication.class, args);
    }
}
