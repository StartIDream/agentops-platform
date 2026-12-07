"""端到端验证：通过 Node(langgraph 模式) 发消息，确认 SSE 事件透传。"""
import json
import urllib.request

BASE = "http://127.0.0.1:3010"


def api(path, body=None, token=None, method=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


login = api("/api/v1/auth/login", {"username": "demo", "password": "demo123"})
token = login["data"]["accessToken"]
print("login ok, token len", len(token))

agents = api("/api/v1/agents", token=token)
agent_list = agents["data"] if isinstance(agents["data"], list) else agents["data"]["list"]
agent_id = next((a["id"] for a in agent_list if a.get("status") == "published"), agent_list[0]["id"])
print("agent", agent_id, "count", len(agent_list))

conv = api("/api/v1/conversations", {"agentId": agent_id}, token=token)
cid = conv["data"]["id"]
print("conversation", cid)

req = urllib.request.Request(
    BASE + f"/api/v1/conversations/{cid}/messages",
    data=json.dumps({"content": "发票怎么开？", "stream": True}).encode(),
    headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=30) as r:
    print("status", r.status, "ctype", r.headers.get("Content-Type"), "engine", r.headers.get("X-AI-Engine"))
    raw = r.read().decode()

blocks = [b for b in raw.split("\n\n") if b.strip()]
from collections import Counter

types = [b.split("\n")[0].replace("event: ", "") for b in blocks]
print("events", len(blocks), dict(Counter(types)))
done = [b for b in blocks if b.startswith("event: done")]
print("done", done[0].split("data: ")[-1][:150] if done else "MISSING")

# 校验历史消息落库
msgs = api(f"/api/v1/conversations/{cid}/messages", token=token)
print("history count", msgs["data"]["total"], [m["role"] for m in msgs["data"]["list"]])
