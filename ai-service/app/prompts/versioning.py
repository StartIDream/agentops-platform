"""Prompt 版本链：sha256 内容哈希、diff、发布/回滚。"""
from __future__ import annotations

import difflib
import hashlib
import json
from typing import Any


def content_hash(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


class PromptVersioning:
    def __init__(self, store: Any) -> None:
        self.store = store

    def get_template(self, name: str):
        return self.store.one("SELECT * FROM prompt_templates WHERE name = ?", (name,))

    def list_templates(self) -> list[dict[str, Any]]:
        rows = self.store.query("SELECT * FROM prompt_templates ORDER BY name")
        return [self._template_dict(r) for r in rows]

    @staticmethod
    def _template_dict(row) -> dict[str, Any]:
        d = dict(row)
        d["tags"] = json.loads(d.get("tags") or "[]")
        return d

    def list_versions(self, name: str) -> list[dict[str, Any]]:
        tpl = self.get_template(name)
        if not tpl:
            return []
        rows = self.store.query(
            "SELECT * FROM prompt_versions WHERE template_id = ? ORDER BY version_no DESC",
            (tpl["id"],),
        )
        return [self._version_dict(r) for r in rows]

    @staticmethod
    def _version_dict(row) -> dict[str, Any]:
        d = dict(row)
        d["variables"] = json.loads(d.get("variables") or "[]")
        return d

    def get_version(self, version_id: int):
        row = self.store.one("SELECT * FROM prompt_versions WHERE id = ?", (version_id,))
        return self._version_dict(row) if row else None

    def get_published(self, name: str, prefer: str = "prod") -> dict[str, Any] | None:
        tpl = self.get_template(name)
        if not tpl:
            return None
        rows = self.store.query(
            "SELECT * FROM prompt_versions WHERE template_id = ? "
            "AND status IN ('prod','canary') ORDER BY "
            "CASE status WHEN ? THEN 0 ELSE 1 END, version_no DESC LIMIT 1",
            (tpl["id"], prefer),
        )
        return self._version_dict(rows[0]) if rows else None

    def create_version(
        self,
        name: str,
        content: str,
        variables: list[str] | None = None,
        change_note: str = "",
        author: str = "user",
        parent_id: int | None = None,
    ) -> dict[str, Any] | None:
        """新建版本：version_no 自增，parent_id 指向上一版形成版本链。"""
        tpl = self.get_template(name)
        if not tpl:
            return None
        if parent_id is None:
            prev = self.store.one(
                "SELECT id FROM prompt_versions WHERE template_id = ? ORDER BY version_no DESC LIMIT 1",
                (tpl["id"],),
            )
            parent_id = prev["id"] if prev else None
        next_no = self.store.one(
            "SELECT COALESCE(MAX(version_no), 0) + 1 AS n FROM prompt_versions WHERE template_id = ?",
            (tpl["id"],),
        )["n"]
        vid = self.store.execute(
            "INSERT INTO prompt_versions"
            "(template_id, version_no, content, content_hash, variables, parent_id, change_note, author, status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft')",
            (
                tpl["id"],
                next_no,
                content,
                content_hash(content),
                json.dumps(variables or [], ensure_ascii=False),
                parent_id,
                change_note,
                author,
            ),
        )
        return self.get_version(vid)

    def publish(self, version_id: int, status: str = "prod") -> bool:
        """发布版本：同模板旧 prod 自动归档，保证同一时刻仅一个 prod。"""
        v = self.get_version(version_id)
        if not v or status not in ("prod", "canary", "archived", "draft"):
            return False
        if status == "prod":
            self.store.execute(
                "UPDATE prompt_versions SET status = 'archived' "
                "WHERE template_id = ? AND status = 'prod' AND id != ?",
                (v["template_id"], version_id),
            )
        self.store.execute(
            "UPDATE prompt_versions SET status = ? WHERE id = ?", (status, version_id)
        )
        self.store.execute(
            "UPDATE prompt_templates SET updated_at = datetime('now') WHERE id = ?",
            (v["template_id"],),
        )
        return True

    def rollback(self, name: str, target_version_id: int) -> dict[str, Any] | None:
        """回滚：把目标版本重新发布为 prod，当前 prod 归档。"""
        target = self.get_version(target_version_id)
        tpl = self.get_template(name)
        if not target or not tpl or target["template_id"] != tpl["id"]:
            return None
        self.publish(target_version_id, "prod")
        return self.get_version(target_version_id)

    def diff(self, a_id: int, b_id: int) -> str:
        a, b = self.get_version(a_id), self.get_version(b_id)
        if not a or not b:
            return ""
        return "".join(
            difflib.unified_diff(
                a["content"].splitlines(keepends=True),
                b["content"].splitlines(keepends=True),
                fromfile=f"v{a['version_no']} ({a['content_hash'][:8]})",
                tofile=f"v{b['version_no']} ({b['content_hash'][:8]})",
            )
        )
