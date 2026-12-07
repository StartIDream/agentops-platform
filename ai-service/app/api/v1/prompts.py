"""Prompt 模板 / 版本 / diff / 发布 / 回滚接口。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from ...deps import get_services

router = APIRouter(prefix="/v1/prompts", tags=["prompts"])


@router.get("/templates")
async def list_templates():
    return {"list": get_services().versioning.list_templates()}


@router.post("/templates")
async def create_template(body: dict[str, Any]):
    s = get_services()
    name = body.get("name", "")
    if not name:
        raise HTTPException(400, "name 必填")
    tid = s.prompt_store.execute(
        "INSERT INTO prompt_templates(name, scene, description, owner, tags) VALUES (?,?,?,?,?)",
        (name, body.get("scene", "custom"), body.get("description", ""),
         body.get("owner", ""), __import__("json").dumps(body.get("tags", []), ensure_ascii=False)),
    )
    return {"id": tid, "name": name}


@router.get("/{name}/versions")
async def list_versions(name: str):
    return {"list": get_services().versioning.list_versions(name)}


@router.get("/{name}/published")
async def get_published(name: str):
    v = get_services().versioning.get_published(name)
    if not v:
        raise HTTPException(404, "无已发布版本")
    return v


@router.post("/{name}/versions")
async def create_version(name: str, body: dict[str, Any]):
    content = body.get("content", "")
    if not content:
        raise HTTPException(400, "content 必填")
    v = get_services().versioning.create_version(
        name, content,
        variables=body.get("variables"),
        change_note=body.get("changeNote", ""),
        author=body.get("author", "user"),
        parent_id=body.get("parentId"),
    )
    if not v:
        raise HTTPException(404, "模板不存在")
    return v


@router.post("/{name}/versions/{version_id}/publish")
async def publish(name: str, version_id: int, body: dict[str, Any] | None = None):
    status = (body or {}).get("status", "prod")
    if not get_services().versioning.publish(version_id, status):
        raise HTTPException(404, "版本不存在")
    return {"ok": True, "versionId": version_id, "status": status}


@router.post("/{name}/rollback")
async def rollback(name: str, body: dict[str, Any]):
    v = get_services().versioning.rollback(name, int(body.get("versionId", 0)))
    if not v:
        raise HTTPException(404, "目标版本不存在")
    return {"ok": True, "rolledBackTo": v}


@router.get("/{name}/diff")
async def diff(name: str, from_id: int, to_id: int):
    return {"diff": get_services().versioning.diff(from_id, to_id)}


@router.post("/{name}/render")
async def render(name: str, body: dict[str, Any]):
    s = get_services()
    version_id = body.get("versionId")
    v = s.versioning.get_version(version_id) if version_id else s.versioning.get_published(name)
    if not v:
        raise HTTPException(404, "版本不存在")
    try:
        return {"rendered": s.registry.render(v["content"], body.get("variables", {}))}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
