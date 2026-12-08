-- Flyway V1：把 Node SQLite 核心表迁为 MySQL 8 InnoDB。
-- 注意：SQLite 的 AUTOINCREMENT → BIGINT AUTO_INCREMENT；CHECK 约束改应用层；
--       所有表补 tenant_id + created_at/updated_at；embedding 列留给 pgvector。

CREATE TABLE users (
  id            VARCHAR(64) PRIMARY KEY,
  tenant_id     VARCHAR(64) NOT NULL DEFAULT 'default',
  username      VARCHAR(64) NOT NULL,
  display_name  VARCHAR(128),
  email         VARCHAR(128),
  password_hash VARCHAR(128) NOT NULL,
  role          VARCHAR(32) NOT NULL DEFAULT 'agent',
  status        TINYINT NOT NULL DEFAULT 1,
  last_login_at DATETIME(3),
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uk_tenant_user (tenant_id, username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE api_keys (
  id          VARCHAR(64) PRIMARY KEY,
  tenant_id   VARCHAR(64) NOT NULL DEFAULT 'default',
  name        VARCHAR(64),
  key_hash    CHAR(64) NOT NULL,
  role        VARCHAR(32),
  revoked     TINYINT NOT NULL DEFAULT 0,
  expires_at  DATETIME(3),
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uk_key_hash (key_hash),
  KEY idx_tenant (tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE agent_configs (
  id           VARCHAR(64) PRIMARY KEY,
  tenant_id    VARCHAR(64) NOT NULL DEFAULT 'default',
  config_key   VARCHAR(128) NOT NULL,
  config_value TEXT,
  scope        VARCHAR(32),
  version      INT NOT NULL DEFAULT 1,
  enabled      TINYINT NOT NULL DEFAULT 1,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_key_active (config_key, enabled, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE audit_logs (
  id          VARCHAR(64) PRIMARY KEY,
  tenant_id   VARCHAR(64) NOT NULL DEFAULT 'default',
  trace_id    VARCHAR(64),
  actor       VARCHAR(64),
  action      VARCHAR(64),
  resource    VARCHAR(128),
  detail      TEXT,
  risk_level  VARCHAR(16) NOT NULL DEFAULT 'low',
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_trace (trace_id),
  KEY idx_actor_time (actor, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE review_queue (
  id          VARCHAR(64) PRIMARY KEY,
  tenant_id   VARCHAR(64) NOT NULL DEFAULT 'default',
  trace_id    VARCHAR(64),
  tool_calls  JSON,
  status      VARCHAR(16) NOT NULL DEFAULT 'pending',
  reviewer    VARCHAR(64),
  decision    VARCHAR(16),
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE message_idempotency (
  id          VARCHAR(64) PRIMARY KEY,
  message_id  VARCHAR(128) NOT NULL,
  consumer    VARCHAR(64) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uk_msg_consumer (message_id, consumer)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
