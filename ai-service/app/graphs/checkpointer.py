"""Checkpointer：配置 REDIS_URL 时用 RedisSaver 跨实例断点续跑，否则用 MemorySaver。"""
from __future__ import annotations

from typing import Any


def build_checkpointer(redis_url: str = "") -> tuple[Any, str]:
    if redis_url:
        try:
            from langgraph.checkpoint.redis import RedisSaver

            cp = RedisSaver.from_conn_string(redis_url)
            cp.setup()
            return cp, "redis"
        except Exception as exc:  # 无 Redis 服务时降级
            print(f"[checkpointer] Redis 不可用，降级 MemorySaver: {exc}")
    from langgraph.checkpoint.memory import MemorySaver

    return MemorySaver(), "memory"
