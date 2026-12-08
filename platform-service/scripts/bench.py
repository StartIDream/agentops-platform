#!/usr/bin/env python3
"""阶段 C jvm-tuning 压测：纯标准库 asyncio 并发 HTTP 压测，采集真实延迟分位数。

用法：python scripts/bench.py [url] [concurrency] [duration_seconds]
输出 JSON 到 stdout，供回填 docs/jvm-tuning.md。无需 wrk/JMeter 等外部工具。
"""
from __future__ import annotations

import asyncio
import json
import statistics
import sys
import time
import urllib.request
from collections import Counter


async def one(url: str, latencies: list[float], errors: Counter) -> None:
    loop = asyncio.get_running_loop()
    start = time.perf_counter()
    try:
        def fetch() -> None:
            with urllib.request.urlopen(url, timeout=5) as r:
                r.read(64)
        await loop.run_in_executor(None, fetch)
        latencies.append((time.perf_counter() - start) * 1000)
    except Exception as e:  # noqa: BLE001 - 压测需统计所有异常类型
        errors[type(e).__name__] += 1


def percentile(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, int(len(sorted_vals) * p))
    return round(sorted_vals[idx], 2)


async def main(url: str, concurrency: int, duration: int) -> dict:
    latencies: list[float] = []
    errors: Counter = Counter()
    end = time.perf_counter() + duration
    stop = asyncio.Event()

    async def worker() -> None:
        while not stop.is_set() and time.perf_counter() < end:
            await one(url, latencies, errors)

    tasks = [asyncio.create_task(worker()) for _ in range(concurrency)]
    await asyncio.sleep(duration)
    stop.set()
    await asyncio.gather(*tasks, return_exceptions=True)

    ordered = sorted(latencies)
    total = len(latencies) + sum(errors.values())
    return {
        "url": url,
        "concurrency": concurrency,
        "duration_seconds": duration,
        "total_requests": total,
        "success": len(latencies),
        "errors": dict(errors),
        "rps": round(total / duration, 1),
        "latency_ms": {
            "p50": percentile(ordered, 0.50),
            "p90": percentile(ordered, 0.90),
            "p95": percentile(ordered, 0.95),
            "p99": percentile(ordered, 0.99),
            "max": round(ordered[-1], 2) if ordered else 0,
            "mean": round(statistics.mean(ordered), 2) if ordered else 0,
        },
    }


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8099/health"
    concurrency = int(sys.argv[2]) if len(sys.argv) > 2 else 50
    duration = int(sys.argv[3]) if len(sys.argv) > 3 else 20
    result = asyncio.run(main(url, concurrency, duration))
    print(json.dumps(result, ensure_ascii=False, indent=2))
