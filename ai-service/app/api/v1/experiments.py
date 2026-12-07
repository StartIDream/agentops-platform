"""A/B 实验接口：创建、分流、指标采集、显著性检验与自动晋升。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from ...deps import get_services

router = APIRouter(prefix="/v1/experiments", tags=["experiments"])


@router.post("")
async def create(body: dict[str, Any]):
    s = get_services()
    try:
        return s.experiments.create(
            template_id=int(body["templateId"]),
            variant_a=int(body["variantA"]),
            variant_b=int(body["variantB"]),
            name=body.get("name", ""),
            traffic_split=float(body.get("trafficSplit", 0.5)),
            metric=body.get("metric", "judge_score"),
            sample_min=int(body.get("sampleMin", 30)),
        )
    except (ValueError, KeyError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("")
async def list_experiments(status: str | None = None):
    return {"list": get_services().experiments.list(status)}


@router.get("/{exp_id}")
async def get(exp_id: int):
    exp = get_services().experiments.get(exp_id)
    if not exp:
        raise HTTPException(404, "实验不存在")
    return exp


@router.post("/{exp_id}/assign")
async def assign(exp_id: int, body: dict[str, Any] | None = None):
    a = get_services().experiments.assign(exp_id, (body or {}).get("requestId"))
    if not a:
        raise HTTPException(404, "实验不存在或已结束")
    return a


@router.post("/{exp_id}/scores")
async def record(exp_id: int, body: dict[str, Any]):
    if not get_services().experiments.record(
        exp_id,
        str(body.get("variant", "")),
        float(body.get("score", 0)),
        str(body.get("requestId", "")),
    ):
        raise HTTPException(400, "记录失败：实验不存在或变体非法")
    return {"ok": True}


@router.post("/{exp_id}/evaluate")
async def evaluate(exp_id: int, body: dict[str, Any] | None = None):
    s = get_services()
    try:
        return s.experiments.evaluate(
            exp_id, auto_promote=bool((body or {}).get("autoPromote", True))
        )
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
