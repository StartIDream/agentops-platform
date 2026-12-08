#!/usr/bin/env python3
"""从 Node SQLite schema.sql 的 24 张表生成 Java 侧 V2 迁移（MySQL + H2）。

目的：让 platform-service 的 MySQL 迁移与 Node SQLite 的业务表集合对齐（24 表），
      V1__init.sql 已有的 6 张简化表（users/api_keys/audit_logs/review_queue/
      agent_configs/message_idempotency）不重复建，其余 20 张由本脚本生成。

做法：解析 SQLite DDL 的列名/类型/默认值，做类型映射：
  TEXT→VARCHAR(255)/CLOB、INTEGER→BIGINT、REAL→DOUBLE、BLOB→BLOB；
  SQLite CHECK/FK 约束交给应用层，迁移只保留列与主键，避免跨库语法差异。
生成物：
  platform-gateway/src/main/resources/db/migration/V2__node_tables.sql
  platform-gateway/src/main/resources/db/h2-schema-v2.sql
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NODE_DDL = ROOT / "server" / "src" / "db" / "schema.sql"
RES = ROOT / "platform-service" / "platform-gateway" / "src" / "main" / "resources" / "db"

# V1 已建，跳过（agent_configs/message_idempotency 是 Java 特有，Node 无）
SKIP = {"users", "api_keys", "audit_logs", "review_queue"}

# 长文本列用 TEXT/CLOB，其余 VARCHAR；这些列在 Node 侧存 JSON 或大段文本
LONG_TEXT = {
    "content", "system_prompt", "display_name", "description", "detail",
    "input_text", "output_text", "expected_output", "output", "input", "value",
    "thinking", "tool_calls", "tool_results", "citations", "result", "arguments",
    "judge_reason", "error", "error_message", "last_error", "comment",
    "workflow_dag", "config_value", "context", "summary", "changelog",
}

TYPE_MAP = {
    "TEXT": "VARCHAR",
    "INTEGER": "BIGINT",
    "REAL": "DOUBLE",
    "BLOB": "BLOB",
    "NUMERIC": "DECIMAL",
}


def parse_tables(ddl: str) -> dict[str, list[tuple[str, str, str]]]:
    """返回 {表名: [(列名, 归一化类型, 默认值片段), ...]}。"""
    tables: dict[str, list[tuple[str, str, str]]] = {}
    # 逐块解析 CREATE TABLE ... ( ... );
    pattern = re.compile(
        r"CREATE TABLE IF NOT EXISTS\s+(\w+)\s*\((.*?)\n\);", re.S | re.I
    )
    for name, body in pattern.findall(ddl):
        cols: list[tuple[str, str, str]] = []
        for raw in body.splitlines():
            line = raw.strip()
            if not line or line.startswith("--"):
                continue
            # 跳过表级约束
            if re.match(r"(UNIQUE|CHECK|FOREIGN|PRIMARY\s+KEY)\b", line, re.I):
                continue
            m = re.match(r"(\w+)\s+(TEXT|INTEGER|REAL|BLOB|NUMERIC)\b(.*)", line, re.I)
            if not m:
                continue
            col, typ, rest = m.group(1), m.group(2).upper(), m.group(3).strip()
            # 默认值：仅保留简单的字面量，跳过 datetime('now') 等 SQLite 函数
            dm = re.search(r"DEFAULT\s+(.+?)(?:\s+(?:NOT\s+NULL|PRIMARY|CHECK|REFERENCES)|,$)", rest, re.I)
            default = ""
            if dm:
                val = dm.group(1).strip().rstrip(",").strip()
                if not re.search(r"datetime\(|CURRENT_|\(", val, re.I):
                    default = f" DEFAULT {val}"
            pk = " PRIMARY KEY" if "PRIMARY KEY" in rest.upper() else ""
            notnull = " NOT NULL" if "NOT NULL" in rest.upper() else ""
            coldef = f"{pk}{notnull}{default}"
            cols.append((col, TYPE_MAP[typ], coldef))
        tables[name] = cols
    return tables


def render(tables: dict[str, list[tuple[str, str, str]]], flavor: str) -> str:
    is_mysql = flavor == "mysql"
    lines = [
        "-- 由 observability/scripts/gen_schema_v2.py 从 server/src/db/schema.sql 自动生成，勿手改。",
        "-- 语义：Node SQLite 24 表业务模型在 Java 侧的 MySQL/H2 映射（V1 已有 6 表不重复）。",
        f"-- 目标：{flavor.upper()} · 本文件新增 {len([t for t in tables if t not in SKIP])} 表，"
        f"与 V1 的 4 张同名表合计覆盖 Node 24 表业务模型",
        "",
    ]
    for name in sorted(tables):
        if name in SKIP:
            continue
        cols = tables[name]
        lines.append(f"CREATE TABLE IF NOT EXISTS {name} (")
        rendered = []
        for col, typ, flags in cols:
            if typ == "VARCHAR":
                actual = ("TEXT" if is_mysql else "CLOB") if col in LONG_TEXT else "VARCHAR(255)"
            else:
                actual = typ
            # MySQL 不允许 TEXT/BLOB 列有 DEFAULT 值（SQLite 允许），生成时需剥离
            if actual in ("TEXT", "CLOB", "BLOB") and " DEFAULT " in flags:
                flags = re.sub(r" DEFAULT [^,]+", "", flags)
            # MySQL 保留字（key/type/status/trigger 等）用反引号包裹；H2 MySQL 模式亦接受
            rendered.append(f"  `{col}` {actual}{flags}")
        lines.append(",\n".join(rendered))
        if is_mysql:
            lines.append(") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;")
        else:
            lines.append(");")
        lines.append("")
    return "\n".join(lines)


def main() -> None:
    ddl = NODE_DDL.read_text(encoding="utf-8")
    tables = parse_tables(ddl)
    expected = {
        "agents", "agent_versions", "conversations", "messages", "tools",
        "mcp_servers", "tool_executions", "knowledge_bases", "documents",
        "chunks", "memories", "traces", "spans", "eval_datasets", "eval_cases",
        "eval_runs", "eval_results", "feedback", "guardrail_events", "model_configs",
    }
    got = set(tables) - SKIP
    missing = expected - got
    if missing:
        raise SystemExit(f"解析缺表: {sorted(missing)}")
    targets = {
        "mysql": RES / "migration" / "V2__node_tables.sql",
        "h2": RES / "h2-schema-v2.sql",
    }
    for flavor, target in targets.items():
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(render(tables, flavor), encoding="utf-8")
        created = len([t for t in tables if t not in SKIP])
        print(f"{target.relative_to(ROOT)}: {created} tables written")


if __name__ == "__main__":
    main()
