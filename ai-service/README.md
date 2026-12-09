# AgentOps AI Service（阶段 B）

Python 3.11+ / FastAPI / LangGraph / LangChain AI 服务。与 Node 主平台通过 **W3C `traceparent`** 打通异构链路，SSE 事件协议与 Node 侧完全一致（10 种事件），前端零改动即可在两套引擎间切换。

## 快速启动

```bash
# 用 uv（推荐）
uv venv .venv --python 3.11
uv pip install -r requirements.txt
.venv/Scripts/python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000

# 或 Docker
docker build -t agentops-ai-service .
docker run -p 8000:8000 --env-file .env agentops-ai-service
```

无 `OPENAI_API_KEY` 时自动进入确定性 Mock 模式（与 Node 侧 Mock 语义一致），可直接离线演示与跑 CI。

## 核心能力

| 模块 | 路径 | 说明 |
|---|---|---|
| SSE 对话 | `POST /v1/chat/stream` | 严格产出 trace/thinking/token/tool_call/tool_result/citation/guardrail/review_required/done/error 十种事件 |
| 人工确认 | `POST /v1/chat/review/{id}/approve` | LangGraph `interrupt` 挂起敏感工具，审批后 `Command(resume)` 断点续跑 |
| LangGraph 图 | `app/graphs/agent_graph.py` | guardrail_in → retrieve → agent → tools → guardrail_out，条件边 + checkpointer |
| Prompt 中心 | `/v1/prompts/*` | Jinja2 变量插值、sha256 版本链、diff、prod/canary 发布、一键回滚 |
| A/B 实验 | `/v1/experiments/*` | 稳定哈希分流、Welch t-test、bootstrap 95% CI、自动晋升 |
| 混合检索 | `/v1/rag/retrieve` | BM25 + 哈希向量 + RRF + Rerank，5 条 FAQ 种子与 Node 侧一致 |
| LCEL 链 | `/v1/rag/answer` | `{context, question} → ChatPromptTemplate → LLM → StrOutputParser` |
| Judge | `app/chains/judge_chain.py` | 四维评分，权重与 Node EvalService 一致（0.4/0.3/0.2/0.1） |

## 双引擎切换

Node 服务设置环境变量即可，前端与 GitHub Pages 演示站点零改动：

```bash
AGENT_ENGINE=node       # 默认：Node 自研 AgentRuntime
AGENT_ENGINE=langgraph  # 转发到本服务，SSE 字节级透传
AI_SERVICE_URL=http://127.0.0.1:8000
```

## 测试与对比

```bash
.venv/Scripts/python.exe -m pytest          # 22 个用例
.venv/Scripts/python.exe scripts/compare_engines.py   # 100 条黄金集双引擎对比
```

对比报告输出到 `server/reports/engine-comparison.md`，数字均为真实运行所得。

## 配置

见 `app/core/config.py`，全部走环境变量：`OPENAI_API_KEY` / `OPENAI_BASE_URL` / `DEFAULT_MODEL` / `REDIS_URL` / `OTEL_EXPORTER_OTLP_ENDPOINT` / `AB_MIN_SAMPLES` 等。

- `REDIS_URL` 配置后用 `RedisSaver` 跨实例断点续跑，否则 `MemorySaver`（仅单进程）。**注意**：`langgraph-checkpoint-redis` 依赖 RediSearch（`FT.*`）与 RedisJSON（`JSON.SET`），必须用 **Redis Stack**（`docker compose --profile infra up -d redis`，镜像 `redis/redis-stack-server`）；普通 `redis:alpine` 会在 `setup()` 阶段报 `unknown command`。验证脚本：`REDIS_URL=redis://127.0.0.1:6379/1 .venv/Scripts/python.exe scripts/verify_checkpointer_redis.py`。
- `OTEL_EXPORTER_OTLP_ENDPOINT` 配置后导出 Span，未配置时仅透传 `traceparent`。
