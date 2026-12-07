"""A/B 实验：稳定哈希分流、指标采集、Welch t-test 与自动晋升闭环。"""
from __future__ import annotations

import hashlib
import json
import math
from typing import Any

from scipy import stats

from .versioning import PromptVersioning


class PromptExperiments:
    def __init__(self, store: Any, versioning: PromptVersioning, settings: Any) -> None:
        self.store = store
        self.versions = versioning
        self.settings = settings

    def create(
        self,
        template_id: int,
        variant_a: int,
        variant_b: int,
        name: str = "",
        traffic_split: float = 0.5,
        metric: str = "judge_score",
        sample_min: int = 30,
    ) -> dict[str, Any]:
        if not 0.0 < traffic_split < 1.0:
            raise ValueError("traffic_split 必须在 (0,1) 区间")
        eid = self.store.execute(
            "INSERT INTO prompt_experiments"
            "(template_id, name, variant_a, variant_b, traffic_split, metric, sample_min) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (template_id, name or f"exp_{template_id}", variant_a, variant_b,
             traffic_split, metric, sample_min),
        )
        return self.get(eid)

    def get(self, exp_id: int) -> dict[str, Any] | None:
        row = self.store.one("SELECT * FROM prompt_experiments WHERE id = ?", (exp_id,))
        return self._dict(row) if row else None

    @staticmethod
    def _dict(row) -> dict[str, Any]:
        d = dict(row)
        d["result"] = json.loads(d["result"]) if d.get("result") else None
        return d

    def list(self, status: str | None = None) -> list[dict[str, Any]]:
        if status:
            rows = self.store.query(
                "SELECT * FROM prompt_experiments WHERE status = ? ORDER BY id DESC", (status,)
            )
        else:
            rows = self.store.query("SELECT * FROM prompt_experiments ORDER BY id DESC")
        return [self._dict(r) for r in rows]

    @staticmethod
    def _bucket(key: str) -> float:
        """稳定哈希分桶：同一 request_id 始终命中同一变体。"""
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        return int(digest[:8], 16) / 0xFFFFFFFF

    def assign(self, exp_id: int, request_id: str | None = None) -> dict[str, Any] | None:
        exp = self.get(exp_id)
        if not exp or exp["status"] != "running":
            return None
        bucket = self._bucket(request_id or str(exp_id))
        if bucket < exp["traffic_split"]:
            return {"variant": "B", "version_id": exp["variant_b"], "experiment_id": exp_id}
        return {"variant": "A", "version_id": exp["variant_a"], "experiment_id": exp_id}

    def record(self, exp_id: int, variant: str, score: float, request_id: str = "") -> bool:
        exp = self.get(exp_id)
        if not exp or variant not in ("A", "B"):
            return False
        self.store.execute(
            "INSERT INTO prompt_scores(experiment_id, variant, score, request_id) VALUES (?, ?, ?, ?)",
            (exp_id, variant, float(score), request_id),
        )
        return True

    def _scores(self, exp_id: int, variant: str) -> list[float]:
        rows = self.store.query(
            "SELECT score FROM prompt_scores WHERE experiment_id = ? AND variant = ? ORDER BY id",
            (exp_id, variant),
        )
        return [float(r["score"]) for r in rows]

    def evaluate(self, exp_id: int, auto_promote: bool = True) -> dict[str, Any]:
        """Welch t-test（不假设等方差）+ lift + 自动晋升。"""
        exp = self.get(exp_id)
        if not exp:
            raise KeyError(f"实验不存在: {exp_id}")
        a, b = self._scores(exp_id, "A"), self._scores(exp_id, "B")
        min_n = self.settings.ab_min_samples
        mean_a = sum(a) / len(a) if a else 0.0
        mean_b = sum(b) / len(b) if b else 0.0
        lift = (mean_b - mean_a) / mean_a if mean_a else 0.0

        p_value = 1.0
        t_stat = 0.0
        if len(a) >= 2 and len(b) >= 2:
            t_stat, p_value = stats.ttest_ind(b, a, equal_var=False)
            t_stat, p_value = float(t_stat), float(p_value)
            if math.isnan(p_value):
                p_value = 1.0

        significant = (
            p_value < self.settings.ab_alpha
            and lift > self.settings.ab_min_lift
            and len(a) >= min_n
            and len(b) >= min_n
        )
        # bootstrap 95% 置信区间（B-A），抽样 2000 次
        ci_low = ci_high = 0.0
        if a and b:
            import random

            rng = random.Random(42)
            diffs = []
            for _ in range(2000):
                sa = sum(rng.choice(a) for _ in range(len(a))) / len(a)
                sb = sum(rng.choice(b) for _ in range(len(b))) / len(b)
                diffs.append(sb - sa)
            diffs.sort()
            ci_low, ci_high = diffs[50], diffs[1949]

        winner = None
        if significant:
            winner = exp["variant_b"] if lift > 0 else exp["variant_a"]
            if auto_promote and winner is not None:
                self.versions.publish(winner, "prod")
                self.store.execute(
                    "UPDATE prompt_experiments SET status = 'promoted', end_at = datetime('now') WHERE id = ?",
                    (exp_id,),
                )

        result = {
            "experiment_id": exp_id,
            "metric": exp["metric"],
            "n_a": len(a),
            "n_b": len(b),
            "mean_a": mean_a,
            "mean_b": mean_b,
            "lift": lift,
            "t_stat": t_stat,
            "p_value": p_value,
            "significant": significant,
            "ci95": [ci_low, ci_high],
            "winner": winner,
            "auto_promoted": bool(significant and auto_promote),
        }
        self.store.execute(
            "UPDATE prompt_experiments SET result = ?, winner = ? WHERE id = ?",
            (json.dumps(result, ensure_ascii=False), winner, exp_id),
        )
        return result
