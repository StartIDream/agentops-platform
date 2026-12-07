"""用 LangChain RecursiveCharacterTextSplitter 重写三级分块（对齐 Node Chunker）。"""
from __future__ import annotations

from langchain_text_splitters import RecursiveCharacterTextSplitter

from .store import tokenize


class DocumentSplitter:
    SEPARATORS = ["\n## ", "\n### ", "\n\n", "\n", "。", "，", " ", ""]

    def __init__(self, chunk_size: int = 500, overlap: int = 50) -> None:
        self.splitter = RecursiveCharacterTextSplitter(
            separators=self.SEPARATORS,
            chunk_size=chunk_size,
            chunk_overlap=overlap,
            length_function=lambda s: len(tokenize(s)),
            add_start_index=True,
        )

    def split(self, text: str) -> list[str]:
        return [c.strip() for c in self.splitter.split_text(text) if c.strip()]
