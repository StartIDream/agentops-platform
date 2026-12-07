"""Prompt 平台：版本链、sha256 diff、发布/回滚与变量校验。"""
from app.prompts.registry import MissingVariableError, PromptRegistry
from app.prompts.versioning import content_hash


def test_seed_templates(client):
    data = client.get("/v1/prompts/templates").json()["list"]
    names = {t["name"] for t in data}
    assert {"rag_answer", "judge", "rerank", "guardrail_clf", "mock_answer"} <= names
    assert len(names) == 6


def test_content_hash_stable():
    assert content_hash("abc") == content_hash("abc")
    assert content_hash("abc") != content_hash("abd")
    assert len(content_hash("abc")) == 64


def test_version_chain_and_diff(client):
    versions = client.get("/v1/prompts/rag_answer/versions").json()["list"]
    v1 = versions[0]
    assert v1["version_no"] == 1 and v1["status"] == "prod"

    created = client.post(
        "/v1/prompts/rag_answer/versions",
        json={"content": v1["content"] + "\n请简洁作答。", "changeNote": "v2"},
    ).json()
    assert created["version_no"] == 2
    assert created["parent_id"] == v1["id"]
    assert created["content_hash"] == content_hash(created["content"])

    diff = client.get(
        f"/v1/prompts/rag_answer/diff?from_id={v1['id']}&to_id={created['id']}"
    ).json()["diff"]
    assert "+++" in diff and "请简洁作答" in diff


def test_publish_and_rollback(client):
    versions = client.get("/v1/prompts/rag_answer/versions").json()["list"]
    v1 = versions[0]
    v2 = client.post(
        "/v1/prompts/rag_answer/versions",
        json={"content": v1["content"] + "\n候选", "changeNote": "v2"},
    ).json()

    assert client.post(
        f"/v1/prompts/rag_answer/versions/{v2['id']}/publish", json={"status": "prod"}
    ).json()["ok"]
    assert client.get("/v1/prompts/rag_answer/published").json()["version_no"] == 2

    rolled = client.post(
        "/v1/prompts/rag_answer/rollback", json={"versionId": v1["id"]}
    ).json()["rolledBackTo"]
    assert rolled["version_no"] == 1
    assert client.get("/v1/prompts/rag_answer/published").json()["version_no"] == 1


def test_render_missing_variable():
    registry = PromptRegistry.__new__(PromptRegistry)
    try:
        registry.render("你好 {{ name }}，{{ age }}", {"name": "张三"})
    except MissingVariableError as exc:
        assert "age" in str(exc)
    else:
        raise AssertionError("缺少变量应抛异常")
    assert registry.render("你好 {{ name }}", {"name": "张三"}) == "你好 张三"
