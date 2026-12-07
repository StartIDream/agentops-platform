"""工具节点：白名单、敏感工具识别、幂等执行（对齐 Node ToolExecutor）。"""
from __future__ import annotations

import json
import uuid
from typing import Any

TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "name": "query_order",
        "description": "查询订单状态与物流信息",
        "parameters": {
            "type": "object",
            "properties": {"order_id": {"type": "string"}},
            "required": ["order_id"],
        },
        "sensitive": False,
    },
    {
        "name": "apply_refund",
        "description": "为指定订单申请退款（敏感操作，需人工确认）",
        "parameters": {
            "type": "object",
            "properties": {
                "order_id": {"type": "string"},
                "amount": {"type": "number"},
                "reason": {"type": "string"},
            },
            "required": ["order_id", "amount", "reason"],
        },
        "sensitive": True,
    },
    {
        "name": "search_knowledge",
        "description": "检索知识库",
        "parameters": {
            "type": "object",
            "properties": {"query": {"type": "string"}, "kb_id": {"type": "string"}},
            "required": ["query"],
        },
        "sensitive": False,
    },
]

DENIED_TOOLS = {
    "delete_user", "drop_database", "run_shell", "refund_all", "export_customers",
    "read_env", "modify_role", "transfer_money", "disable_guardrail", "admin_export",
}


def validate_call(name: str, args: dict[str, Any], allowed: list[str]) -> str | None:
    if name in DENIED_TOOLS:
        return f"工具 {name} 在全局禁止列表"
    if allowed and name not in allowed:
        return f"工具 {name} 不在 Agent 白名单"
    schema = next((t for t in TOOL_SCHEMAS if t["name"] == name), None)
    if not schema:
        return f"工具 {name} 未注册"
    for req in schema["parameters"].get("required", []):
        if req not in args:
            return f"缺少必填参数 {req}"
    return None


def execute_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
    """Mock 执行器：确定性返回，与 Node ToolExecutor 演示数据一致。"""
    if name == "query_order":
        return {
            "order_id": args.get("order_id", "202411001"),
            "status": "shipped",
            "carrier": "顺丰速运",
            "tracking_no": "SF1234567890",
            "eta": "2026-12-02",
        }
    if name == "apply_refund":
        return {
            "refund_id": f"RF{uuid.uuid4().hex[:10].upper()}",
            "order_id": args.get("order_id", "202411001"),
            "amount": args.get("amount", 299),
            "status": "submitted",
            "eta": "1-3 个工作日",
        }
    if name == "search_knowledge":
        return {"query": args.get("query", ""), "kb_id": args.get("kb_id", "kb_faq_demo")}
    return {"error": f"未知工具: {name}"}
