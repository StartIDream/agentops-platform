"""引用覆盖率口径：验证 Python compare_engines.py 与 Node EvalService 同公式。"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "compare_engines.py"


@pytest.fixture(scope="module")
def compare():
    spec = importlib.util.spec_from_file_location("compare_engines", _SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_citation_recall_all_hit(compare):
    results = [
        {
            "expected_citations": ["售后 FAQ 手册"],
            "citation_docs": ["售后 FAQ 手册"],
        },
        {
            "expected_citations": ["售后 FAQ 手册"],
            "citation_docs": ["售后 FAQ 手册", "其他"],
        },
    ]
    assert compare.citation_recall(results) == 1.0


def test_citation_recall_partial(compare):
    results = [
        {"expected_citations": ["售后 FAQ 手册"], "citation_docs": ["售后 FAQ 手册"]},
        {"expected_citations": ["售后 FAQ 手册"], "citation_docs": []},
    ]
    assert compare.citation_recall(results) == 0.5


def test_citation_recall_no_declaration_returns_zero(compare):
    # 分母为 0 时返回 0，不产生虚假 100%（口径统一前 Node 侧就是这个问题）
    results = [{"expected_citations": [], "citation_docs": ["售后 FAQ 手册"]}]
    assert compare.citation_recall(results) == 0.0


def test_citation_recall_substring_match(compare):
    # 与 Node 侧 a.includes(d) || d.includes(a) 一致的包含匹配
    results = [
        {
            "expected_citations": ["售后 FAQ"],
            "citation_docs": ["售后 FAQ 手册"],
        }
    ]
    assert compare.citation_recall(results) == 1.0
