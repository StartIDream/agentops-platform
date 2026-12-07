"""RAG 文档/分块存储。

阶段 B 用 SQLite + 哈希向量（与 Node 侧 EmbeddingClient 的 mock 模式一致），
阶段 C 可切 pgvector/MySQL。语料与 server/src/db/client.ts 的 5 条 FAQ 种子保持一致。
"""
from __future__ import annotations

import json
import math
import re
import sqlite3
import threading
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  knowledge_base_id TEXT NOT NULL,
  name TEXT NOT NULL,
  file_type TEXT,
  status TEXT DEFAULT 'ready',
  chunk_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  knowledge_base_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  content TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  metadata TEXT,
  embedding TEXT
);
CREATE INDEX IF NOT EXISTS idx_chunks_kb ON chunks(knowledge_base_id);
"""

FAQS: list[tuple[str, str, str]] = [
    (
        "chunk_seed_1",
        "## 一、退换货规则\n\n签收后 7 天内支持无理由退货，商品需保持完好、配件齐全。生鲜、定制类商品不支持无理由退货。质量问题导致的退换货，运费由平台承担。",
        "一、退换货规则",
    ),
    (
        "chunk_seed_2",
        "## 二、退款时效\n\n退款审核通过后，款项将原路退回，一般 1-3 个工作日到账；银行卡渠道可能延迟至 5 个工作日。订单未发货时申请退款，通常 2 小时内完成审核并原路退回。",
        "二、退款时效",
    ),
    (
        "chunk_seed_3",
        "## 三、发票说明\n\n订单完成后 30 天内可申请开票，支持电子普票与增值税专用发票。电子发票可在订单详情页「申请发票」入口自助开具，通常在 24 小时内发送到预留邮箱。专票需提供公司名称、纳税人识别号。",
        "三、发票说明",
    ),
    (
        "chunk_seed_4",
        "## 四、运费规则\n\n普通会员单笔满 99 元包邮，未满收取 8 元运费；黄金及以上会员全场包邮。偏远地区加收 5 元。",
        "四、运费规则",
    ),
    (
        "chunk_seed_5",
        "## 五、保修与会员\n\n保修期自签收之日起计算，默认为 12 个月。人为损坏不在免费保修范围内。金卡会员享有专属客服、免运费、生日礼包等权益。会员积分可用于抵扣订单金额，100 积分抵扣 1 元，有效期 12 个月。",
        "五、保修与会员",
    ),
]

_TOKEN_RE = re.compile(r"[a-zA-Z]+|\d+|[\u4e00-\u9fff]{1,2}")


def tokenize(text: str) -> list[str]:
    return [t.lower() for t in _TOKEN_RE.findall(text)]


def hash_embedding(text: str, dim: int = 256) -> list[float]:
    """确定性哈希向量，与 Node EmbeddingClient mock 语义一致（无 Key 演示用）。"""
    vec = [0.0] * dim
    for tok in tokenize(text):
        h = int(__import__("hashlib").md5(tok.encode("utf-8")).hexdigest()[:8], 16)
        vec[h % dim] += 1.0
        vec[(h >> 8) % dim] += 0.5
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


class RagStore:
    def __init__(self, db_path: str | Path, seed: bool = True) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        with self._connect() as conn:
            conn.executescript(SCHEMA)
        if seed:
            self.seed()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=10, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def seed(self) -> None:
        with self._lock, self._connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM chunks WHERE knowledge_base_id = 'kb_faq_demo' LIMIT 1"
            ).fetchone()
            if exists:
                return
            conn.execute(
                "INSERT OR IGNORE INTO documents(id, knowledge_base_id, name, file_type, chunk_count) "
                "VALUES ('doc_faq_seed','kb_faq_demo','售后 FAQ 手册','md',?)",
                (len(FAQS),),
            )
            for cid, content, heading in FAQS:
                conn.execute(
                    "INSERT OR IGNORE INTO chunks"
                    "(id, knowledge_base_id, document_id, content, chunk_index, metadata, embedding) "
                    "VALUES (?, 'kb_faq_demo', 'doc_faq_seed', ?, ?, ?, ?)",
                    (cid, content, FAQS.index((cid, content, heading)),
                     json.dumps({"heading": heading}, ensure_ascii=False),
                     json.dumps(hash_embedding(content))),
                )

    def all_chunks(self, kb_id: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM chunks WHERE knowledge_base_id = ? ORDER BY chunk_index", (kb_id,)
            ).fetchall()
        return [
            {
                "chunkId": r["id"],
                "documentId": r["document_id"],
                "content": r["content"],
                "metadata": json.loads(r["metadata"] or "{}"),
                "embedding": json.loads(r["embedding"] or "[]"),
            }
            for r in rows
        ]

    def document_name(self, doc_id: str) -> str:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT name FROM documents WHERE id = ?", (doc_id,)).fetchone()
        return row["name"] if row else doc_id

    def add_chunks(self, kb_id: str, doc_id: str, name: str, chunks: list[str]) -> int:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO documents(id, knowledge_base_id, name, file_type, chunk_count) "
                "VALUES (?, ?, ?, 'md', ?)",
                (doc_id, kb_id, name, len(chunks)),
            )
            for i, content in enumerate(chunks):
                cid = f"{doc_id}_c{i}"
                conn.execute(
                    "INSERT OR REPLACE INTO chunks"
                    "(id, knowledge_base_id, document_id, content, chunk_index, metadata, embedding) "
                    "VALUES (?,?,?,?,?,?,?)",
                    (cid, kb_id, doc_id, content, i,
                     json.dumps({"heading": ""}, ensure_ascii=False),
                     json.dumps(hash_embedding(content))),
                )
        return len(chunks)
