-- H2 版 Prompt 四表（对应 V3__prompt_experiments.sql，供本地/测试使用）。
-- 由 MySQL DDL 手工转写：ENGINE/CHARSET 去掉，ON UPDATE 去掉，TEXT→CLOB，JSON→VARCHAR(JSON 字符串)。
CREATE TABLE IF NOT EXISTS prompt_templates (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(64)  NOT NULL,
  scene       VARCHAR(32)  NOT NULL,
  description CLOB,
  owner       VARCHAR(64),
  tags        VARCHAR(512),
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_prompt_tpl_name (name)
);

CREATE TABLE IF NOT EXISTS prompt_versions (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_id  BIGINT       NOT NULL,
  version_no   INT          NOT NULL,
  content      CLOB         NOT NULL,
  content_hash CHAR(64)     NOT NULL,
  variables    VARCHAR(512),
  parent_id    BIGINT,
  change_note  CLOB,
  author       VARCHAR(64),
  status       VARCHAR(16)  NOT NULL DEFAULT 'draft',
  created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_prompt_tpl_ver (template_id, version_no),
  KEY idx_prompt_ver_status (template_id, status)
);

CREATE TABLE IF NOT EXISTS prompt_experiments (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  template_id   BIGINT       NOT NULL,
  name          VARCHAR(128),
  variant_a     BIGINT       NOT NULL,
  variant_b     BIGINT       NOT NULL,
  traffic_split DECIMAL(3,2) NOT NULL DEFAULT 0.50,
  metric        VARCHAR(32)  NOT NULL DEFAULT 'judge_score',
  sample_min    INT          NOT NULL DEFAULT 30,
  start_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  end_at        TIMESTAMP,
  result        VARCHAR(2048),
  winner        BIGINT,
  status        VARCHAR(16)  NOT NULL DEFAULT 'running',
  KEY idx_prompt_exp_status (status)
);

CREATE TABLE IF NOT EXISTS prompt_scores (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  experiment_id BIGINT      NOT NULL,
  `variant`    VARCHAR(8)   NOT NULL,
  score        DOUBLE       NOT NULL,
  request_id   VARCHAR(64),
  created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_prompt_score_exp_var (experiment_id, `variant`)
);
