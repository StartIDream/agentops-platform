-- 由 observability/scripts/gen_schema_v2.py 从 server/src/db/schema.sql 自动生成，勿手改。
-- 语义：Node SQLite 24 表业务模型在 Java 侧的 MySQL/H2 映射（V1 已有 6 表不重复）。
-- 目标：MYSQL · 本文件新增 20 表，与 V1 的 4 张同名表合计覆盖 Node 24 表业务模型

CREATE TABLE IF NOT EXISTS agent_versions (
  `id` VARCHAR(255) PRIMARY KEY,
  `agent_id` VARCHAR(255) NOT NULL,
  `tenant_id` VARCHAR(255) NOT NULL,
  `version_no` BIGINT NOT NULL,
  `system_prompt` TEXT NOT NULL,
  `tools_config` VARCHAR(255) NOT NULL DEFAULT '[]',
  `rag_config` VARCHAR(255) NOT NULL DEFAULT '{}',
  `model_config` VARCHAR(255) NOT NULL DEFAULT '{}',
  `workflow_dag` TEXT,
  `changelog` TEXT,
  `is_active` BIGINT NOT NULL DEFAULT 0,
  `published_at` VARCHAR(255),
  `created_by` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS agents (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `description` TEXT,
  `avatar_url` VARCHAR(255),
  `mode` VARCHAR(255) NOT NULL,
  `model_provider` VARCHAR(255) NOT NULL DEFAULT 'openai',
  `model_name` VARCHAR(255) NOT NULL DEFAULT 'gpt-4o-mini',
  `temperature` DOUBLE NOT NULL DEFAULT 0.3,
  `max_tokens` BIGINT NOT NULL DEFAULT 4096,
  `system_prompt` TEXT NOT NULL,
  `workflow_dag` TEXT,
  `guardrail_config` VARCHAR(255) NOT NULL DEFAULT '{}',
  `memory_enabled` BIGINT NOT NULL DEFAULT 1,
  `fallback_agent_id` VARCHAR(255),
  `status` VARCHAR(255) NOT NULL,
  `created_by` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS chunks (
  `id` VARCHAR(255) PRIMARY KEY,
  `knowledge_base_id` VARCHAR(255) NOT NULL,
  `document_id` VARCHAR(255) NOT NULL,
  `tenant_id` VARCHAR(255) NOT NULL,
  `content` TEXT NOT NULL,
  `chunk_index` BIGINT NOT NULL DEFAULT 0,
  `token_count` BIGINT NOT NULL DEFAULT 0,
  `metadata` VARCHAR(255) NOT NULL DEFAULT '{}',
  `embedding` BLOB,
  `embedding_model` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS conversations (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `agent_id` VARCHAR(255) NOT NULL,
  `agent_version_id` VARCHAR(255),
  `user_id` VARCHAR(255),
  `channel` VARCHAR(255) NOT NULL,
  `title` VARCHAR(255),
  `status` VARCHAR(255) NOT NULL,
  `summary` TEXT,
  `context_tokens` BIGINT NOT NULL DEFAULT 0,
  `message_count` BIGINT NOT NULL DEFAULT 0,
  `last_message_at` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS documents (
  `id` VARCHAR(255) PRIMARY KEY,
  `knowledge_base_id` VARCHAR(255) NOT NULL,
  `tenant_id` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `file_type` VARCHAR(255) NOT NULL,
  `file_size` BIGINT NOT NULL DEFAULT 0,
  `storage_path` VARCHAR(255),
  `content_hash` VARCHAR(255),
  `status` VARCHAR(255) NOT NULL,
  `chunk_count` BIGINT NOT NULL DEFAULT 0,
  `version` BIGINT NOT NULL DEFAULT 1,
  `error` TEXT,
  `created_by` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS eval_cases (
  `id` VARCHAR(255) PRIMARY KEY,
  `dataset_id` VARCHAR(255) NOT NULL,
  `tenant_id` VARCHAR(255) NOT NULL,
  `input_text` TEXT NOT NULL,
  `expected_output` TEXT,
  `expected_tool_calls` VARCHAR(255) NOT NULL DEFAULT '[]',
  `expected_citations` VARCHAR(255) NOT NULL DEFAULT '[]',
  `tags` VARCHAR(255) NOT NULL DEFAULT '[]',
  `difficulty` VARCHAR(255) NOT NULL,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS eval_datasets (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `description` TEXT,
  `agent_id` VARCHAR(255),
  `version` BIGINT NOT NULL DEFAULT 1,
  `case_count` BIGINT NOT NULL DEFAULT 0,
  `created_by` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS eval_results (
  `id` VARCHAR(255) PRIMARY KEY,
  `run_id` VARCHAR(255) NOT NULL,
  `case_id` VARCHAR(255) NOT NULL,
  `tenant_id` VARCHAR(255) NOT NULL,
  `output_text` TEXT,
  `tool_calls` TEXT NOT NULL,
  `citations` TEXT NOT NULL,
  `scores` VARCHAR(255) NOT NULL DEFAULT '{}',
  `overall_score` DOUBLE NOT NULL DEFAULT 0,
  `passed` BIGINT NOT NULL DEFAULT 0,
  `judge_reason` TEXT,
  `latency_ms` BIGINT NOT NULL DEFAULT 0,
  `token_prompt` BIGINT NOT NULL DEFAULT 0,
  `token_completion` BIGINT NOT NULL DEFAULT 0,
  `cost_cny` DOUBLE NOT NULL DEFAULT 0,
  `error` TEXT,
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS eval_runs (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `dataset_id` VARCHAR(255) NOT NULL,
  `agent_id` VARCHAR(255) NOT NULL,
  `agent_version_id` VARCHAR(255),
  `name` VARCHAR(255),
  `mode` VARCHAR(255) NOT NULL,
  `status` VARCHAR(255) NOT NULL,
  `total_cases` BIGINT NOT NULL DEFAULT 0,
  `passed_cases` BIGINT NOT NULL DEFAULT 0,
  `avg_score` DOUBLE NOT NULL DEFAULT 0,
  `metrics` VARCHAR(255) NOT NULL DEFAULT '{}',
  `started_at` VARCHAR(255) NOT NULL,
  `finished_at` VARCHAR(255),
  `triggered_by` VARCHAR(255),
  `error` TEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS feedback (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `conversation_id` VARCHAR(255),
  `message_id` VARCHAR(255),
  `user_id` VARCHAR(255),
  `rating` BIGINT NOT NULL,
  `tags` VARCHAR(255) NOT NULL DEFAULT '[]',
  `comment` TEXT,
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS guardrail_events (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `conversation_id` VARCHAR(255),
  `trace_id` VARCHAR(255),
  `message_id` VARCHAR(255),
  `rule_name` VARCHAR(255) NOT NULL,
  `event_type` VARCHAR(255) NOT NULL,
  `severity` VARCHAR(255) NOT NULL,
  `input_snippet` VARCHAR(255),
  `action` VARCHAR(255) NOT NULL,
  `detail` TEXT NOT NULL,
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS knowledge_bases (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `description` TEXT,
  `embedding_model` VARCHAR(255) NOT NULL DEFAULT 'text-embedding-3-small',
  `chunk_size` BIGINT NOT NULL DEFAULT 500,
  `chunk_overlap` BIGINT NOT NULL DEFAULT 50,
  `top_k` BIGINT NOT NULL DEFAULT 5,
  `similarity_threshold` DOUBLE NOT NULL DEFAULT 0.65,
  `rerank_enabled` BIGINT NOT NULL DEFAULT 1,
  `status` VARCHAR(255) NOT NULL,
  `doc_count` BIGINT NOT NULL DEFAULT 0,
  `chunk_count` BIGINT NOT NULL DEFAULT 0,
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mcp_servers (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `url` VARCHAR(255) NOT NULL,
  `transport` VARCHAR(255) NOT NULL,
  `auth_config` VARCHAR(255) NOT NULL DEFAULT '{}',
  `status` VARCHAR(255) NOT NULL,
  `tool_count` BIGINT NOT NULL DEFAULT 0,
  `last_error` TEXT,
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS memories (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `user_id` VARCHAR(255),
  `conversation_id` VARCHAR(255),
  `type` VARCHAR(255) NOT NULL,
  `key` VARCHAR(255) NOT NULL,
  `value` TEXT NOT NULL,
  `importance` DOUBLE NOT NULL DEFAULT 0.5,
  `source_message_id` VARCHAR(255),
  `status` VARCHAR(255) NOT NULL,
  `access_count` BIGINT NOT NULL DEFAULT 0,
  `expires_at` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS messages (
  `id` VARCHAR(255) PRIMARY KEY,
  `conversation_id` VARCHAR(255) NOT NULL,
  `tenant_id` VARCHAR(255) NOT NULL,
  `role` VARCHAR(255) NOT NULL,
  `content` TEXT NOT NULL,
  `thinking` TEXT,
  `tool_calls` TEXT NOT NULL,
  `tool_results` TEXT NOT NULL,
  `citations` TEXT NOT NULL,
  `token_prompt` BIGINT NOT NULL DEFAULT 0,
  `token_completion` BIGINT NOT NULL DEFAULT 0,
  `latency_ms` BIGINT NOT NULL DEFAULT 0,
  `model_name` VARCHAR(255),
  `status` VARCHAR(255) NOT NULL,
  `error_message` TEXT,
  `parent_id` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS model_configs (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `provider` VARCHAR(255) NOT NULL,
  `model_name` VARCHAR(255) NOT NULL,
  `api_key_env` VARCHAR(255),
  `base_url` VARCHAR(255),
  `max_tokens` BIGINT NOT NULL DEFAULT 4096,
  `temperature_default` DOUBLE NOT NULL DEFAULT 0.3,
  `cost_per_million_input` DOUBLE NOT NULL DEFAULT 0,
  `cost_per_million_output` DOUBLE NOT NULL DEFAULT 0,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS spans (
  `id` VARCHAR(255) PRIMARY KEY,
  `trace_id` VARCHAR(255) NOT NULL,
  `parent_span_id` VARCHAR(255),
  `name` VARCHAR(255) NOT NULL,
  `kind` VARCHAR(255) NOT NULL,
  `status` VARCHAR(255) NOT NULL DEFAULT 'ok',
  `start_offset_ms` BIGINT NOT NULL DEFAULT 0,
  `duration_ms` BIGINT NOT NULL DEFAULT 0,
  `input` TEXT NOT NULL,
  `output` TEXT NOT NULL,
  `token_prompt` BIGINT NOT NULL DEFAULT 0,
  `token_completion` BIGINT NOT NULL DEFAULT 0,
  `error` TEXT,
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS tool_executions (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `conversation_id` VARCHAR(255),
  `message_id` VARCHAR(255),
  `trace_id` VARCHAR(255),
  `tool_id` VARCHAR(255),
  `tool_name` VARCHAR(255) NOT NULL,
  `arguments` TEXT NOT NULL,
  `result` TEXT,
  `status` VARCHAR(255) NOT NULL,
  `error` TEXT,
  `latency_ms` BIGINT NOT NULL DEFAULT 0,
  `idempotency_key` VARCHAR(255),
  `confirmed_by` VARCHAR(255),
  `created_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS tools (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `display_name` TEXT NOT NULL,
  `description` TEXT NOT NULL,
  `source` VARCHAR(255) NOT NULL,
  `schema_json` VARCHAR(255) NOT NULL DEFAULT '{}',
  `endpoint` VARCHAR(255),
  `http_method` VARCHAR(255) NOT NULL DEFAULT 'POST',
  `auth_config` VARCHAR(255) NOT NULL DEFAULT '{}',
  `mcp_server_url` VARCHAR(255),
  `timeout_ms` BIGINT NOT NULL DEFAULT 10000,
  `require_confirmation` BIGINT NOT NULL DEFAULT 0,
  `enabled` BIGINT NOT NULL DEFAULT 1,
  `created_at` VARCHAR(255) NOT NULL,
  `updated_at` VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS traces (
  `id` VARCHAR(255) PRIMARY KEY,
  `tenant_id` VARCHAR(255) NOT NULL,
  `conversation_id` VARCHAR(255),
  `message_id` VARCHAR(255),
  `agent_id` VARCHAR(255),
  `user_id` VARCHAR(255),
  `channel` VARCHAR(255) NOT NULL DEFAULT 'web',
  `trigger` VARCHAR(255) NOT NULL DEFAULT 'user',
  `status` VARCHAR(255) NOT NULL,
  `input_text` TEXT,
  `output_text` TEXT,
  `total_latency_ms` BIGINT NOT NULL DEFAULT 0,
  `token_prompt` BIGINT NOT NULL DEFAULT 0,
  `token_completion` BIGINT NOT NULL DEFAULT 0,
  `cost_cny` DOUBLE NOT NULL DEFAULT 0,
  `model_name` VARCHAR(255),
  `error` TEXT,
  `created_at` VARCHAR(255) NOT NULL,
  `finished_at` VARCHAR(255)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
