-- Flyway V3：Prompt 实验室的四张表（阶段 B 补齐）。
-- 来源：ai-service/app/prompts/store.py 的 SQLite schema，迁为 MySQL 8 InnoDB。
-- 说明：这四张表不属于 Node 24 表业务模型，是 Python AI 服务新增的 Prompt 版本/A-B 数据，
--       在 Java 侧建表使三语言数据模型统一由 Flyway 管理（见 docs/schema-mapping.md）。
-- 注意：TEXT/JSON 列不给默认值（MySQL 8 不允许 TEXT DEFAULT）；保留字用反引号转义。

CREATE TABLE IF NOT EXISTS prompt_templates (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(64)  NOT NULL,
  scene       VARCHAR(32)  NOT NULL,
  description TEXT,
  owner       VARCHAR(64),
  tags        JSON,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uk_prompt_tpl_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS prompt_versions (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_id  BIGINT       NOT NULL,
  version_no   INT          NOT NULL,
  content      TEXT         NOT NULL,
  content_hash CHAR(64)     NOT NULL,
  variables    JSON,
  parent_id    BIGINT,
  change_note  TEXT,
  author       VARCHAR(64),
  status       VARCHAR(16)  NOT NULL DEFAULT 'draft',
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uk_prompt_tpl_ver (template_id, version_no),
  KEY idx_prompt_ver_status (template_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS prompt_experiments (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_id   BIGINT       NOT NULL,
  name          VARCHAR(128),
  variant_a     BIGINT       NOT NULL,
  variant_b     BIGINT       NOT NULL,
  traffic_split DECIMAL(3,2) NOT NULL DEFAULT 0.50,
  metric        VARCHAR(32)  NOT NULL DEFAULT 'judge_score',
  sample_min    INT          NOT NULL DEFAULT 30,
  start_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  end_at        DATETIME(3),
  result        JSON,
  winner        BIGINT,
  status        VARCHAR(16)  NOT NULL DEFAULT 'running',
  KEY idx_prompt_exp_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS prompt_scores (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT      NOT NULL,
  `variant`    VARCHAR(8)   NOT NULL,
  score        DOUBLE       NOT NULL,
  request_id   VARCHAR(64),
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_prompt_score_exp_var (experiment_id, `variant`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
