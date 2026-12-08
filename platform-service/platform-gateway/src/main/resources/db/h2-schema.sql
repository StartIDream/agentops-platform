-- H2 本地/测试 schema（MySQL MODE）: 与 V1__init.sql 字段对齐，去掉 MySQL 专有语法。
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  username VARCHAR(64) NOT NULL,
  display_name VARCHAR(128),
  email VARCHAR(128),
  password_hash VARCHAR(128) NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'agent',
  status INT NOT NULL DEFAULT 1,
  last_login_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS api_keys (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  name VARCHAR(64),
  key_hash CHAR(64) NOT NULL,
  role VARCHAR(32),
  revoked INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS agent_configs (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  config_key VARCHAR(128) NOT NULL,
  config_value CLOB,
  scope VARCHAR(32),
  version INT NOT NULL DEFAULT 1,
  enabled INT NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  trace_id VARCHAR(64),
  actor VARCHAR(64),
  action VARCHAR(64),
  resource VARCHAR(128),
  detail CLOB,
  risk_level VARCHAR(16) NOT NULL DEFAULT 'low',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS review_queue (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  trace_id VARCHAR(64),
  tool_calls CLOB,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  reviewer VARCHAR(64),
  decision VARCHAR(16),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS message_idempotency (
  id VARCHAR(64) PRIMARY KEY,
  message_id VARCHAR(128) NOT NULL,
  consumer VARCHAR(64) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 系统配置种子
INSERT INTO agent_configs (id, config_key, config_value, scope, version, enabled)
VALUES ('cfg_bootstrap', 'agent.default_engine', 'node', 'agent', 1, 1);
