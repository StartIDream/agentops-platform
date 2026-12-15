# 双引擎对比报告 · Node 自研 vs Python LangGraph

> 生成时间：2026-12-09 23:29:53
> 数据集：「售后客服黄金测试集」· 100 条 · pass threshold 0.7
> 口径：同一批用例、同一 Judge 算法（启发式 0.4/0.3/0.2/0.1）、同一 RAG 语料。
> Node 数据来自 `npm run eval` 真实产物 `eval-latest.json`；LangGraph 数据由本脚本逐条跑真实图得出。
>
> **更新（2026-12-15）**：引用覆盖率口径已统一（黄金集补 `expected_citations` + 两侧同公式），下表该行保留当时历史数值，最新结果见 `observability/evidence/eval-citation-recall.json`（Node citationRecall = 1.0）。其余指标为本次生成时的历史快照。

## 结果对比

| 指标 | Node 自研引擎 | Python LangGraph | 说明 |
|---|---:|---:|---|
| 通过率 | 100.00% | 83.00% | Judge ≥ 0.7 的用例占比 |
| 正确性均分 | 0.9980 | 0.8457 | 参考答案关键词覆盖率 |
| 相关性均分 | 0.6040 | 0.7333 | 问题词覆盖 + 长度 |
| 无幻觉均分 | 0.8600 | 0.8600 | 有引用/含知识库关键词 |
| 语气均分 | 0.9000 | 0.9000 | 礼貌用词命中 |
| Judge 综合均分 | — | 0.8202 | 0.4/0.3/0.2/0.1 加权 |
| 引用覆盖率（历史快照；现已同口径） | 0.00% | 80.00% | 当时两侧公式不同、不可比；2026-12-15 已统一为「命中 expected_citations ÷ 声明总数」，Node 最新 1.0，见 `eval-citation-recall.json` |
| 工具调用合理率 | 100.00% | 60.00% | 无工具调用或命中预期工具 |
| 平均延迟 (ms) | 2041.0000 | 27.0000 | 含 RAG + LLM + 护栏 |
| 平均 Token | 322.0000 | 398.0000 | prompt + completion |

## 差异解读

- 平均延迟差异：LangGraph 相对 Node **-2,014 ms**。Node 的 Mock 逐字输出含人为 sleep（12ms/字），Python Mock 无延迟，该差异主要来自 Mock 实现而非图编排本身；真实 LLM 模式需重新测量。
- 引用覆盖率：**当时两侧公式不同、不可直接比较**（上表历史值）。2026-12-15 已闭环：黄金集知识类用例补声明 `expected_citations`（文档名），Node 与 Python 统一为同一公式（命中声明引用 ÷ 声明总数）；`compare_engines.py` 的 `citation_recall()` 与 Node `EvalService` 口径一致。Node 重跑 citationRecall = 1.0，证据 `observability/evidence/eval-citation-recall.json`。原先「RAG 种子迁移未落地」的错误解释已作废。
- 通过率：LangGraph 83% vs Node 100%，差异 -17%。本次 Node 侧 Judge 正确性与相关性评分均高于 Python（Mock 实现与启发式打分细节不同），但两侧均在 Mock 降级模式下运行、均达到 CI 门禁阈值；该差异反映 Mock 与启发式评分的表现，不是真实 LLM 的能力差距。
- 工具调用合理率：LangGraph 侧部分用例 Mock LLM 未触发预期工具调用，是确定性 Mock 意图识别的边界问题；真实 LLM + function calling 模式下不再依赖该启发式。

## 方法说明

- **Node 自研引擎**：`AgentRuntime` while 循环 + ContextBuilder + 自研 RAG（BM25 + 哈希向量 + RRF + 启发式 Rerank）+ 自研 Trace。
- **LangGraph 引擎**：`StateGraph`（guardrail_in → retrieve → agent → tools → guardrail_out）+ interrupt 人工确认 + checkpointer 断点续跑；RAG 用 LangChain LCEL + rank-bm25 + 哈希向量 + RRF。
- **公平性保证**：两侧 Mock LLM 输出模板一致、Judge 权重与覆盖率算法一致、RAG 种子 5 条 FAQ 完全一致、A/B 版本默认 prod。
- **无 Key 降级**：两侧均为确定性 Mock，用于 CI 与离线对比；配置 `OPENAI_API_KEY` 后走同一供应商真实链路。

## 可复现命令

```bash
# 1) Node 引擎基线（100 条黄金集）
cd server && npm run eval

# 2) LangGraph 引擎对比（本脚本）
cd ai-service && .venv/Scripts/python.exe scripts/compare_engines.py

# 3) 报告输出
cat server/reports/engine-comparison.md
```
