"""文档加载：迁移 Node DocumentParser 支持的常见格式（txt/md/json/csv）。"""
from __future__ import annotations

import csv
import io
import json
from pathlib import Path


def load_document(name: str, content: bytes) -> str:
    suffix = Path(name).suffix.lower()
    if suffix in (".txt", ".md", ".markdown"):
        return content.decode("utf-8", errors="replace")
    if suffix == ".json":
        data = json.loads(content.decode("utf-8", errors="replace"))
        if isinstance(data, str):
            return data
        return json.dumps(data, ensure_ascii=False, indent=2)
    if suffix == ".csv":
        reader = csv.reader(io.StringIO(content.decode("utf-8-sig", errors="replace")))
        return "\n".join(", ".join(row) for row in reader)
    # 其他格式（pdf/docx）阶段 B 保留接口，由 Node DocumentParser 处理后回传纯文本
    return content.decode("utf-8", errors="replace")
