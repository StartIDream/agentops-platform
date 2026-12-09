"""Checkpointer：配置 REDIS_URL 时用 RedisSaver 跨实例断点续跑，否则用 MemorySaver。"""
from __future__ import annotations

from typing import Any


def build_checkpointer(redis_url: str = "") -> tuple[Any, str]:
    if redis_url:
        try:
            import redis
            from langgraph.checkpoint.redis import RedisSaver

            # 新版 langgraph-checkpoint-redis（0.6+）的 from_conn_string 返回 context
            # manager，不适合长期存活的 graph；直接用 redis 客户端构造 RedisSaver，
            # 连接生命周期交给进程，create_indexes 建索引（幂等）。
            client = redis.Redis.from_url(redis_url, decode_responses=False)
            client.ping()
            cp = RedisSaver(redis_client=client)
            # 0.1.x 用 setup()，0.6+ 用 create_indexes()，两者都依赖 Redis Stack 模块
            if hasattr(cp, "setup"):
                cp.setup()
            else:
                cp.create_indexes()
            return cp, "redis"
        except Exception as exc:  # 无 Redis 服务或版本不兼容时降级
            print(f"[checkpointer] Redis 不可用，降级 MemorySaver: {exc}")
    from langgraph.checkpoint.memory import MemorySaver

    return MemorySaver(), "memory"
