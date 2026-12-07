"""配置：全部通过环境变量注入，与 Node 侧 config/index.ts 对齐。"""
from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(Path(__file__).resolve().parents[2] / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # 服务
    host: str = "0.0.0.0"
    port: int = 8000
    log_level: str = "INFO"

    # LLM：无 Key 时自动 Mock，与 Node 侧 useMockLLM 语义一致
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    default_model: str = "gpt-4o-mini"
    temperature: float = 0.3
    max_react_steps: int = 8

    # Prompt 存储（阶段 B 用 SQLite；阶段 C Java 服务接管后切 MySQL）
    db_path: str = "data/ai-service.db"

    # Redis checkpointer：未配置时用内存 checkpointer（断点续跑仅限单进程）
    redis_url: str = ""

    # OpenTelemetry：配置 endpoint 后导出 Span，否则只透传 traceparent
    otel_exporter_otlp_endpoint: str = ""

    # A/B 自动晋升阈值
    ab_min_samples: int = 30
    ab_min_lift: float = 0.02
    ab_alpha: float = 0.05

    @property
    def use_mock_llm(self) -> bool:
        return os.getenv("AI_USE_MOCK_LLM", "").lower() in ("1", "true") or not self.openai_api_key

    @property
    def db_file(self) -> Path:
        p = Path(self.db_path)
        if not p.is_absolute():
            p = Path(__file__).resolve().parents[2] / p
        p.parent.mkdir(parents=True, exist_ok=True)
        return p


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
