"""阶段 B 验收：RedisSaver 跨进程断点恢复验证。

模拟验收清单第 4 条「杀掉 ai-service 进程后，Redis checkpointer 能从断点恢复」：
- 实例 A：构造带 interrupt 的最小 LangGraph 图，连真实 RedisSaver，跑到中断点并落库；
- 进程 A 退出（本脚本用两个独立的 checkpointer 实例模拟，语义等价）；
- 实例 B：新建 RedisSaver 连同一个 Redis，用同一 thread_id 读取状态，确认 interrupt 仍在，
  再用 Command(resume=...) 继续执行到 END，确认状态可恢复且不丢。

前置：docker compose --profile infra up -d redis（REDIS_URL 默认 redis://127.0.0.1:6379/1）
用法：.venv/Scripts/python.exe scripts/verify_checkpointer_redis.py
证据：写入 observability/evidence/checkpointer-redis-resume.json
"""
from __future__ import annotations

import json
import os
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from langgraph.checkpoint.redis import RedisSaver  # noqa: E402
from langgraph.graph import END, START, StateGraph  # noqa: E402
from langgraph.types import Command, interrupt  # noqa: E402
from typing import Annotated, TypedDict  # noqa: E402

from langgraph.graph.message import add_messages  # noqa: E402

REDIS_URL = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/1")
EVIDENCE = Path(__file__).resolve().parents[2] / "observability" / "evidence" / "checkpointer-redis-resume.json"


class State(TypedDict):
    messages: Annotated[list, add_messages]
    approved: bool


def build_graph(checkpointer: RedisSaver):
    def agent(_: State):
        return {"messages": [("assistant", "waiting for approval")]}

    def human(_: State):
        decision = interrupt({"question": "approve tool call?"})
        return {"approved": bool(decision)}

    def finish(state: State):
        return {"messages": [("assistant", f"resumed approved={state['approved']}")]}

    b = StateGraph(State)
    b.add_node("agent", agent)
    b.add_node("human", human)
    b.add_node("finish", finish)
    b.add_edge(START, "agent")
    b.add_edge("agent", "human")
    b.add_edge("human", "finish")
    b.add_edge("finish", END)
    return b.compile(checkpointer=checkpointer, interrupt_before=["human"])


def main() -> int:
    thread_id = f"verify_resume_{uuid.uuid4().hex[:8]}"
    config = {"configurable": {"thread_id": thread_id}}

    import redis

    def new_saver() -> RedisSaver:
        client = redis.Redis.from_url(REDIS_URL, decode_responses=False)
        client.ping()
        saver = RedisSaver(redis_client=client)
        # 兼容新旧版本：0.1.x 用 setup()，0.6+ 用 create_indexes()
        if hasattr(saver, "setup"):
            saver.setup()
        else:
            saver.create_indexes()
        return saver

    # ── 实例 A：跑到中断点 ──────────────────────────────────────────
    cp_a = new_saver()
    graph_a = build_graph(cp_a)
    graph_a.invoke({"messages": [("user", "refund please")]}, config=config)
    snapshot = graph_a.get_state(config)
    interrupted = bool(snapshot.next)
    # get_state 能从 Redis 读回快照即证明已落库（快照来自新一次读，不是实例内缓存）
    saved = snapshot is not None and bool(snapshot.values.get("messages"))
    print(f"[A] thread={thread_id} next={snapshot.next} checkpoint_readable={saved}")

    # ── 实例 B：模拟进程重启后新建 checkpointer，读同一 thread ──────
    cp_b = new_saver()
    graph_b = build_graph(cp_b)
    snapshot_b = graph_b.get_state(config)
    next_b = list(snapshot_b.next) if snapshot_b else []
    messages_before = len(snapshot_b.values.get("messages", [])) if snapshot_b else 0

    graph_b.invoke(Command(resume=True), config=config)
    snapshot_c = graph_b.get_state(config)
    messages_after = len(snapshot_c.values.get("messages", [])) if snapshot_c else 0
    finished = not snapshot_c.next

    passed = interrupted and saved and "human" in next_b and messages_after > messages_before and finished
    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "redis_url": REDIS_URL,
        "thread_id": thread_id,
        "instance_a": {
            "checkpoint_readable_from_redis": saved,
            "interrupted_before_human": interrupted,
            "next_nodes": list(snapshot.next),
        },
        "instance_b_after_restart": {
            "checkpointer": "new RedisSaver instance on same Redis",
            "next_nodes_before_resume": next_b,
            "messages_before_resume": messages_before,
            "messages_after_resume": messages_after,
            "reached_end": finished,
        },
        "passed": passed,
        "note": "验证 RedisSaver 跨实例持久化与 Command(resume) 断点续跑；review session 内存态不在本验证范围",
    }
    EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[B] next_before={next_b} messages {messages_before}→{messages_after} finished={finished}")
    print(f"证据: {EVIDENCE}")
    print("PASS" if passed else "FAIL")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
