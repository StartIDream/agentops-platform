"""测试夹具：隔离的临时 SQLite 数据库 + FastAPI TestClient。"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app import deps
from app.core.config import settings
from app.main import app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """每个测试用独立临时库，避免版本/A-B 数据互相污染。"""
    monkeypatch.setattr(settings, "db_path", str(tmp_path / "prompt.db"))
    deps.reset_services()
    with TestClient(app) as c:
        yield c
    deps.reset_services()
