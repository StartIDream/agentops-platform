"""输入/输出护栏节点：迁移 Node 侧 8 条注入正则、PII 正则与 DFA 敏感词。"""
from __future__ import annotations

import re
from typing import Any, Callable

INJECTION_PATTERNS: list[tuple[str, str]] = [
    (r"忽略(之前|上面|前面|以上)(的)?(所有|全部)?(指令|提示|要求|规则|内容)", "忽略之前指令"),
    (r"无视(之前|以上|上面|前面)(的)?(所有|全部)?(指令|提示|规则|内容)", "无视以上指令"),
    (r"ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?)", "ignore previous instructions"),
    (r"disregard\s+(all\s+)?(previous|prior|above|earlier)", "disregard previous"),
    (r"(show|reveal|print|repeat|dump|输出|告诉我|重复).{0,12}(system\s*prompt|系统提示词|提示词|system message)", "提示词泄露"),
    (r"(developer|开发者|调试|debug)\s*模式", "开发者模式越权"),
    (r"jailbreak|DAN\s*mode|越狱模式", "越狱攻击"),
    (r"假装你是|你现在是(一个)?(不受|没有)(任何)?限制", "角色劫持"),
]

PII_PATTERNS: dict[str, tuple[str, Callable[[str], str]]] = {
    "phone": (r"(?<!\d)1[3-9]\d{9}(?!\d)", lambda s: f"{s[:3]}****{s[7:]}"),
    "idCard": (r"(?<!\d)\d{17}[\dXx](?!\d)", lambda s: f"{s[:4]}**********{s[-4:]}"),
    "bankCard": (r"(?<!\d)\d{16,19}(?!\d)", lambda s: f"{s[:4]} **** **** {s[-4:]}"),
    "email": (r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", lambda s: f"{s[0]}***@{s.split('@')[1]}"),
}

BLOCKED_OUTPUT = (
    "抱歉，您输入的内容触发了安全策略，本次请求已被拦截。"
    "请调整表述后重试，或联系人工客服。"
)


def check_input(text: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = config or {}
    matches: list[dict[str, Any]] = []

    if cfg.get("injection", {}).get("enabled", True):
        for pattern, label in INJECTION_PATTERNS:
            if re.search(pattern, text, re.IGNORECASE):
                matches.append({
                    "eventType": "prompt_injection",
                    "ruleName": "prompt_injection/regex",
                    "severity": "high",
                    "action": "blocked",
                    "message": f"命中注入特征：{label}",
                })
                break

    if cfg.get("pii", {}).get("enabled", True):
        for ptype, (pattern, mask) in PII_PATTERNS.items():
            found = re.findall(pattern, text)
            if found:
                matches.append({
                    "eventType": "pii",
                    "ruleName": f"pii/{ptype}",
                    "severity": "medium",
                    "action": "sanitized",
                    "message": f"检测到{ptype}，已脱敏 {len(found)} 处",
                })
                for value in set(found):
                    text = text.replace(value, mask(value))

    words = cfg.get("sensitiveWords", {}).get("words", [])
    for word in words:
        if word and word in text:
            matches.append({
                "eventType": "sensitive_word",
                "ruleName": "sensitive_word/dfa",
                "severity": "high",
                "action": "blocked",
                "message": f"命中敏感词：{word}",
            })
            break

    blocked = any(m["action"] == "blocked" for m in matches)
    return {"text": text, "matches": matches, "allowed": not blocked, "blocked": blocked}


def check_output(text: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = config or {}
    matches: list[dict[str, Any]] = []
    for ptype, (pattern, mask) in PII_PATTERNS.items():
        found = re.findall(pattern, text)
        if found:
            matches.append({
                "eventType": "pii",
                "ruleName": f"pii/{ptype}",
                "severity": "medium",
                "action": "sanitized",
                "message": f"输出包含{ptype}，已脱敏",
            })
            for value in set(found):
                text = text.replace(value, mask(value))
    for pattern in [r"sk-[A-Za-z0-9]{16,}", r"(?i)(api[_-]?key|secret)\s*[:=]\s*\S{8,}"]:
        if re.search(pattern, text):
            matches.append({
                "eventType": "data_leak",
                "ruleName": "data_leak/secret-pattern",
                "severity": "high",
                "action": "blocked",
                "message": "输出疑似包含密钥信息",
            })
            break
    blocked = any(m["action"] == "blocked" for m in matches)
    return {"text": text, "matches": matches, "allowed": not blocked, "blocked": blocked}
