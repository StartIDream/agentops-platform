# AgentOps Platform · 智能客服 Agent 平台

[![CI](https://github.com/StartIDream/agentops-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/StartIDream/agentops-platform/actions/workflows/ci.yml)
[![Deploy Demo to Pages](https://github.com/StartIDream/agentops-platform/actions/workflows/pages.yml/badge.svg)](https://github.com/StartIDream/agentops-platform/actions/workflows/pages.yml)
![Node](https://img.shields.io/badge/Node-20-339933) ![Python](https://img.shields.io/badge/Python-3.11-3776AB) ![Java](https://img.shields.io/badge/Java-17-007396) ![License](https://img.shields.io/badge/license-MIT-blue)

**在线演示**：<https://startidream.github.io/agentops-platform/>（由 [`.github/workflows/pages.yml`](.github/workflows/pages.yml) 以 `VITE_DEMO_MODE=1` 自动部署，浏览器内 Mock，无需后端）

---

这不是一个"能聊天的 Demo"，而是一个**围绕 Agent 系统的可观测、可评测、可复现问题搭建的平台工程展示项目**：Node 交互层 + Python 智能层 + Java 平台治理层用 W3C `traceparent` 串成一条链路，配一套能自动卡住回归的质量门禁，并把每一处没做完的地方都写清楚。

> 项目全部数据为 Demo 种子，无真实用户流量。它展示的是**工程方法与验证能力**，不是生产系统的业务效果。请结合第 6 节「已知边界」阅读，避免过度解读量化数字。

## 读者导航

| 你想做什么 | 直接看 |
|---|---|
| 把项目跑起来 / 部署到本机 | [1. 五分钟跑起来](#1-五分钟跑起来) · [5. 部署与配置](#5-部署与配置) |
| 判断技术深度（面试 / 评审） | [2. 架构](#2-架构) · [4. 质量门禁与证据](#4-质量门禁与证据) · [6. 已知边界](#6-已知边界与未完成项) |
| 二次开发 / 复跑验证 | [3. 功能清单](#3-功能清单) · [4.4 可复跑脚本](#44-可复跑脚本) · [7. 文档索引](#7-文档索引) |

---

## 1. 五分钟跑起来

### 前置要求

| 场景 | 需要 |
|---|---|
| 只跑核心（Node + 前端） | Node.js 20+ |
| 双引擎（+ Python） | 再加 Python 3.11+ |
| Java 平台层 | 再加 JDK 17+（**可选**，主链路不依赖）；Maven 用仓库自带的 `./mvnw` wrapper，无需本地安装 |
| Docker 部署 | Docker Engine + Docker Compose v2 |

**无 LLM 密钥也能跑**：`OPENAI_API_KEY` 留空时，Node 与 Python 两侧同时进入确定性 Mock 模式，CI、评测、演示全部离线可复现。

### 方式 A：Docker（推荐）

```bash
git clone https://github.com/StartIDream/agentops-platform.git
cd agentops-platform
cp .env.example .env
docker compose up -d --build          # 默认 3 个服务：server / web / ai-service
```

按需拉起可选栈：

```bash
docker compose --profile observability up -d   # Jaeger / Prometheus / Grafana / OTel Collector
docker compose --profile infra up -d           # MySQL / Redis / RabbitMQ
docker compose --profile observability --profile infra ps
```

> 国内网络如无法访问 Docker Hub / PyPI，先读 [5.3 国内镜像源与两个真实踩坑](#53-国内镜像源与两个真实踩坑)。

### 方式 B：本地开发（三进程）

```bash
# 终端 1 · Node 交互层（:3000）
cd server && npm ci && npm run init-db && npm run dev

# 终端 2 · 前端（:5173）
cd web && npm ci && npm run dev

# 终端 3 · Python 智能层（:8000，仅 AGENT_ENGINE=langgraph 时需要）
cd ai-service && python -m venv .venv
.venv/Scripts/pip install -r requirements.txt        # Linux/macOS 用 .venv/bin/pip
.venv/Scripts/python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

`server` 的 `.env` 默认 `AI_SERVICE_URL=http://127.0.0.1:8000`；Docker 内 compose 会自动覆盖为服务名 `http://ai-service:8000`。

### 访问入口

| 服务 | 地址 | 说明 |
|---|---|---|
| 前端 | <http://localhost:8080> | Docker；本地 dev 为 <http://localhost:5173> |
| 后端 | <http://localhost:3000/health> | 返回 `status` 与当前 `engine` |
| ai-service | 容器内 `http://ai-service:8000/v1/health` | **不映射宿主机端口**，只经 Node 代理转发 |
| Jaeger UI | <http://localhost:16686> | `observability` profile |
| Prometheus | <http://localhost:9090> | 同上 |
| Grafana | <http://localhost:3001> | 同上，默认 `admin/admin` |
| RabbitMQ 管理台 | <http://localhost:15672> | `infra` profile |
| Java 网关 | <http://localhost:8081> | `observability` profile，**需先 `./mvnw package` 生成 fat jar** |

### 演示账号与双引擎切换

- 本地模式：`demo / demo123`；在线演示模式任意账号密码即可登录。若 `.env` 覆盖了演示账号配置，以 `.env` 为准。
- 切换引擎只改环境变量，**前端与代码零改动**：

```dotenv
AGENT_ENGINE=node          # 默认，Node 自研 AgentRuntime
AGENT_ENGINE=langgraph     # 转发到 Python，SSE 字节级透传（10 种事件协议一致）
AI_SERVICE_URL=http://127.0.0.1:8000
```

---

## 2. 架构

### 2.1 为什么是三种语言

按**职责边界**分层，不是技术栈堆砌：

| 层 | 技术 | 职责 |
|---|---|---|
| 交互层 | Node 20 · TypeScript · Express · SQLite(better-sqlite3) | SSE 流式对话、会话/知识库 CRUD、RAG、评测、Prompt 代理、成本归因 |
| 智能层 | Python 3.11 · FastAPI · LangGraph · LangChain | StateGraph 编排、interrupt 人工确认、Prompt 版本/A-B、混合检索、LCEL 链 |
| 平台治理层 | Java 17 · Spring Boot 3 · MyBatis · Flyway · Redisson | JWT/API Key、幂等、限流、审计、分布式锁、MQ 拓扑、30 表迁移（**独立可选模块**） |
| 前端 | React 18 · Vite · TDesign · Zustand | 12 个页面，含 Prompt 实验室、评测看板、Trace 详情 |
| 可观测 | OTel Collector · Jaeger · Prometheus · Grafana | 三语言统一 trace + spanmetrics 指标 |

三者不是孤岛：Java 网关生成 `traceparent`，Node 侧 OTel SDK `extract` 恢复 remote parent 再 `inject`，Python 侧从入站 `traceparent` 恢复父 Span。证据 `observability/evidence/jaeger-three-lang-summary.json` 记录 **1 个 traceId、3 个 service、7 个 span**（服务名 `agentops-node` / `agentops-python` / `platform-gateway`；当前 compose 为 Python 侧显式配置 `OTEL_SERVICE_NAME=agentops-ai-service`，属命名差异而非链路差异）。

### 2.2 目录结构（精简）

```
agent-platform/
├── server/                 # Node 交互层
│   ├── src/core/           # agent / rag / eval / guardrail / tools / trace / memory / llm / review
│   ├── src/routes/         # 11 个路由（agents, conversations, eval, rag, promptProxy ...）
│   ├── src/db/             # schema.sql（24 表）+ 迁移
│   ├── scripts/eval-cli.ts # 评测 CLI，可直挂 CI 门禁
│   ├── tests/              # Vitest（13 文件 / 78 用例）
│   └── reports/            # eval-latest.{json,md}、engine-comparison.md
├── ai-service/             # Python 智能层
│   ├── app/graphs/         # agent_graph.py / checkpointer.py / nodes/
│   ├── app/prompts/        # 版本链、A/B 实验、store
│   ├── app/rag/            # BM25 + 哈希向量 + RRF + Rerank
│   ├── scripts/            # compare_engines.py / verify_checkpointer_redis.py / e2e_check.py
│   └── tests/              # pytest（31 用例）
├── platform-service/       # Java 平台层（Maven 多模块）
│   ├── platform-{gateway,auth,common,config,audit,task}/
│   ├── platform-gateway/src/main/resources/db/migration/  # V1(6) + V2(20) + V3(4) = 30 表
│   ├── scripts/            # bench.py（40 并发压测）/ start-with-otel.sh
│   └── Jenkinsfile
├── web/                    # React 前端（src/pages 12 个页面）
├── observability/          # otel-collector-config.yaml / prometheus / grafana
│   ├── scripts/            # 4 个 verify 脚本 + gen_schema_v2.py
│   └── evidence/           # 6 份落盘证据（见 4.5）
├── docs/                   # dev-plan / api-reference / sample-kb 语料 / schema.sql / screenshots
├── docker-compose.yml      # 3 默认服务 + 2 个 profile
└── .env.example            # 全部环境变量（含注释与边界说明）
```

---

## 3. 功能清单

| 模块 | 关键实现 | 代码位置 |
|---|---|---|
| Agent 运行时 | ReAct while 循环、ContextBuilder、8 步上限、工具超时、MCP 工具注册 | `server/src/core/agent/` |
| SSE 对话 | 10 种事件（trace/thinking/token/tool_call/tool_result/citation/guardrail/review_required/done/error） | `server/src/routes/conversations.ts` |
| RAG | 文档解析分块 → **BM25 + 哈希向量 → RRF 融合 → 启发式 Rerank** → 低置信度兜底 → 引用溯源 | `server/src/core/rag/`、`ai-service/app/rag/` |
| 工具与 MCP | 内置工具、MCP Server 注册、敏感工具人工确认（LangGraph `interrupt` + `Command(resume)`） | `server/src/core/tools/`、`ai-service/app/graphs/` |
| 安全护栏 | 输入/输出双向护栏、注入检测、审计留痕 | `server/src/core/guardrail/` |
| Trace | 自研 Span 树 / 成本归因（按模型单价）/ Dashboard | `server/src/core/trace/`、`server/src/routes/traces.ts` |
| 质量评测 | 100 条黄金集、LLM-as-Judge 四维评分、CI 门禁（阈值 0.7） | `server/src/core/eval/`、`server/scripts/eval-cli.ts` |
| Prompt 实验室 | Jinja2 插值、sha256 版本链、diff、prod/canary、一键回滚；经 Node 代理转发 | `ai-service/app/prompts/`、`server/src/routes/promptProxy.ts` |
| A/B 实验 | 稳定哈希分流、Welch t-test、bootstrap 95% CI、自动晋升 | `ai-service/app/prompts/experiments.py` |
| 双引擎对比 | 同一黄金集跑两套引擎，输出可比性报告 | `ai-service/scripts/compare_engines.py` |
| 可观测 | W3C traceparent 三语言贯通、spanmetrics、Jaeger/Prometheus/Grafana 面板 | `observability/` |
| Java 平台层 | JWT/API Key（DB 只存 SHA-256 摘要）、SETNX 幂等、Redisson 锁、限流、RabbitMQ ACK/DLQ、Flyway 30 表 | `platform-service/` |

> **RAG 选型说明**：当前是 BM25 + 本地哈希向量的混合检索，不是向量数据库。语料为 5 条 Demo FAQ，这个量级下向量库优势体现不出来，而 BM25 可解释、零额外依赖、便于离线验证。**真实业务上万文档必须上混合检索 + 向量库，这是明确的未完成项**（见第 6 节）。

---

## 4. 质量门禁与证据

这是项目最花力气的部分：**每个量化数字都有可复跑脚本，能落盘的都落盘了**。CI 由 `.github/workflows/ci.yml` 定义，5 个 job 全部真跑。

### 4.1 CI 门禁

| Job | 内容 |
|---|---|
| `build` | server：build / lint / format:check / **test:coverage**；web：build + **test:coverage** |
| `ai-service` | Python `pytest`（SSE 契约、护栏、Prompt、A/B、RAG） |
| `java-service` | `./mvnw -B test` + `./mvnw -B -DskipTests package`（CI 走 wrapper，与本地一致） |
| `eval-gate` | `npm run eval -- --threshold 0.7`，通过率低于阈值直接非零退出 |
| `observability` | 校验 YAML/JSON 配置、全 profile compose 配置、Node/Python `traceparent` 同 traceId 断言 |

覆盖率门禁写在 `server/vitest.config.ts`：`statements / branches / functions / lines ≥ 60`，实测 **76.61%**（`server/coverage/coverage-summary.json`）。

### 4.2 测试实跑

| 套件 | 命令 | 结果 |
|---|---|---|
| Node Vitest | `cd server && npx vitest run` | 13 文件 / **78 passed** |
| Web Vitest | `cd web && npm test` | 1 文件 / **15 passed**（API 契约层） |
| Python pytest | `cd ai-service && python -m pytest` | **31 用例** |
| Java JUnit | `cd platform-service && ./mvnw -B test` | **31 个 @Test** |
| 覆盖率 | `cd server && npm run test:coverage` | **84.07% ≥ 60%**（EvalService 75.75%）；web **97.17% ≥ 60%** |

### 4.3 评测与双引擎对比

`server/reports/eval-latest.json`：100 条黄金集、**86/100 通过**、综合均分 **0.814**、平均延迟 1584ms（Mock 逐字输出含人为 sleep，不代表真实 LLM）、**引用覆盖率 1.0**。

`server/reports/engine-comparison.md` 是同一黄金集跑 Node 与 LangGraph 的对比。引用覆盖率曾有**口径不一致**的历史问题，现已闭环：

> 原 Node 侧按「命中 `expected_citations` 比例」计算，但黄金集未声明该字段、分母恒 0；Python 侧按「输出至少 1 条 citation 的占比」计算，两者不可比。现已在黄金集为知识类用例补声明 `expected_citations`（文档名），并把两侧统一为同一公式（命中声明引用 ÷ 声明总数）。重跑 Node 侧 citationRecall 由 0 → **1.0**，证据见 `observability/evidence/eval-citation-recall.json`。

通过率、延迟的差异主要来自两侧 Mock 实现与启发式打分细节，**不是真实 LLM 的能力差距**；两侧均在 Mock 降级模式下运行且都达到门禁阈值。

### 4.4 可复跑脚本

```bash
# 评测与对比
cd server && npm run eval -- --threshold 0.7
cd ai-service && python scripts/compare_engines.py

# 基础设施：Redis 幂等 / Redisson 锁 / RabbitMQ 队列拓扑 / MySQL 30 表迁移
bash observability/scripts/verify-infra.sh

# 可观测：三语言 trace 传播、Jaeger 端到端
bash observability/scripts/verify-trace-propagation.sh
bash observability/scripts/verify-jaeger-e2e.sh

# Jenkinsfile 各 stage 命令的本机等价执行（无 Jenkins controller）
bash observability/scripts/verify-jenkins-stages.sh

# Redis checkpointer 断点续跑（需 Redis Stack + REDIS_URL，见 5.3）
python ai-service/scripts/verify_checkpointer_redis.py

# JVM 40 并发压测
python platform-service/scripts/bench.py http://127.0.0.1:8099/health 40 20
```

### 4.5 落盘证据清单（`observability/evidence/`）

| 文件 | 结论 |
|---|---|
| `jaeger-three-lang-summary.json` / `jaeger-three-lang-trace.json` | 1 个 traceId、3 个 service、7 个 span |
| `jvm-bench-40conc.json` | 40 并发 × 20s：72,439 请求、**0 错误**、RPS **3621.9**、P50/P90/**P95 17.51ms**/P99 25.67ms |
| `jvm-gc-summary.json` / `jvm-gc-bench.log` | 81 次 Young GC、**0 次 Full GC**、平均暂停 1.65ms、P95 3.876ms |
| `jenkins-stages-local.json` | 5 个 stage 的本机等价命令全部通过；**明确标注「非完整 Jenkins job」** |
| `checkpointer-redis-resume.json` | Redis Stack 上 **RedisSaver 跨实例断点续跑通过**：实例 A 在 interrupt 点落库，新建的 RedisSaver 实例读到同一 thread 的断点并 `Command(resume)` 续跑到 END；`passed: true` |
| `eval-citation-recall.json` | 引用覆盖率口径统一后实跑：100 条评测 **citationRecall = 1.0**（20 条知识用例命中 `expected_citations`），口径统一前分母恒 0 |
| `parallel-retrieval-bench.json` | JVM 方法级微基准（200 次、模拟 12ms 检索）：串行 P95 26.913ms vs 并行 14.943ms，**1.80×**；源自 `ParallelRetrievalBenchIT` 的 surefire 报告 |

`server/reports/` 另有 `eval-latest.json` / `eval-latest.md` / `engine-comparison.md`。

---

## 5. 部署与配置

### 5.1 Compose 服务矩阵

| 服务 | Profile | 宿主机端口 | 备注 |
|---|---|---|---|
| `server` | 默认 | 3000 | 依赖 `ai-service`（`depends_on`），健康检查 `/health` |
| `web` | 默认 | 8080 → 80 | 依赖 `server` |
| `ai-service` | 默认 | **无** | 仅容器网络内 `http://ai-service:8000` 可达 |
| `otel-collector` | observability | 4317 / 4318 / 8889 | 依赖 `jaeger` |
| `jaeger` | observability | 16686 | |
| `prometheus` | observability | 9090 | 依赖 `otel-collector` |
| `grafana` | observability | 3001 → 3000 | 默认 `admin/admin` |
| `platform-gateway` | observability | 8081 | 需先 `./mvnw -B -DskipTests package` 生成 fat jar |
| `redis` | infra | 6379 | 默认 Redis Stack 镜像 |
| `rabbitmq` | infra | 5672 / 15672 | |
| `mysql` | infra | 3306 | |

数据卷：`./data/agent.db`（Node SQLite）与 `./data/ai-service/ai-service.db`（Prompt 实验室）均挂载，容器重建不丢数据。

### 5.2 环境变量

全部变量及注释见 `.env.example`（含 LLM、Embedding/RAG、Agent 运行时、双引擎、OTel、镜像源）。要点：

- `OPENAI_API_KEY` 留空 → 自动 Mock；生产环境通过平台注入，**不要写进镜像或仓库**。
- `JWT_SECRET` 生产必须换成 ≥16 位随机值。
- API Key 明文只以 `ak_` 前缀交给调用方，DB 只存 SHA-256 摘要。
- `.env` 在 `.gitignore` 中，**不入库**；CI 里用 `touch .env` 生成空占位以校验 compose。

### 5.3 国内镜像源与两个真实踩坑

国内无法访问 Docker Hub 时，先 `docker pull` 再在 `.env` 指定镜像名（所有镜像名在 compose 中均已参数化）：

```dotenv
NODE_IMAGE=docker.m.daocloud.io/library/node:20-alpine
NGINX_IMAGE=docker.m.daocloud.io/library/nginx:alpine
PYTHON_IMAGE=docker.m.daocloud.io/library/python:3.11-slim
PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
JAEGER_IMAGE=docker.m.daocloud.io/jaegertracing/all-in-one:1.57
PROMETHEUS_IMAGE=docker.m.daocloud.io/prom/prometheus:v2.53.0
GRAFANA_IMAGE=docker.m.daocloud.io/grafana/grafana:11.1.0
OTEL_COLLECTOR_IMAGE=docker.m.daocloud.io/otel/opentelemetry-collector-contrib:0.111.0
RABBITMQ_IMAGE=docker.m.daocloud.io/rabbitmq:3.13-management-alpine
MYSQL_IMAGE=docker.m.daocloud.io/mysql:8.0
```

**踩坑 1 · ai-service 镜像曾永久构建失败**（`b6ac799` 修复）。`requirements.txt` 里 `opentelemetry-instrumentation-fastapi>=0.46` 这个包**所有版本都是 beta**（`0.46b0` < `0.46`），pip 默认跳过预发布，导致 `no matching distribution`。代码实际是手动 OTel 埋点（`trace.get_tracer` + `start_as_current_span`），从未使用自动 instrumentation，故删除该依赖；同时给 Dockerfile 加可选 `PIP_INDEX_URL` build arg（默认 PyPI，不影响 CI/他人）。本地实测 pip 解析从 215s 降到 43s。

**踩坑 2 · ai-service 不要直连 `localhost:8000`**。compose 故意不映射该端口，它只在容器网络内被 `server` 通过服务名访问。验证 Python 链路请走 Node 代理（如 `GET /api/v1/prompts/templates`），而不是宿主机 curl 8000。

**Redis 说明**：`langgraph-checkpoint-redis` 依赖 RediSearch(`FT.*`) 与 RedisJSON(`JSON.SET`)，普通 `redis:7-alpine` 会报 unknown command，因此 compose 默认用 Redis Stack 镜像。启用断点续跑需在 `.env` 配置 `REDIS_URL=redis://redis:6379/0`（容器内服务名），启动后 ai-service 日志显示 `checkpointer=redis`；留空则降级内存 checkpointer，**不影响主功能**。跨实例断点续跑已实跑通过，证据见 `observability/evidence/checkpointer-redis-resume.json`。

### 5.4 数据库与迁移

- Node 侧 SQLite：`server/src/db/schema.sql`，24 张表，`npm run init-db` 初始化。
- Java 侧 Flyway：`V1__init.sql`(6) + `V2__node_tables.sql`(20) + `V3__prompt_experiments.sql`(4) = **30 张表**。`V2` 由 `observability/scripts/gen_schema_v2.py` 从 Node DDL 自动生成而非手写；`SchemaConsistencyTest` 断言表集合与同名表列一致；`V3` 的 Prompt 四表手动对齐 `ai-service/app/prompts/store.py`。
- `bash observability/scripts/verify-infra.sh` 在真实 MySQL 8 容器中跑完 V1+V2+V3 并核对表数。

### 5.5 日常启停

```bash
docker compose --profile observability --profile infra up -d
docker compose --profile observability --profile infra down      # 保留卷
docker compose logs -f server ai-service
```

---

## 6. 已知边界与未完成项

**这份清单是项目的一部分，不是免责声明。** 面试/评审时，能说清"做到哪、没做到哪、为什么"比假装全做完更有价值。

| 项 | 状态 | 原因 / 影响 |
|---|---|---|
| 业务数据真实性 | **全 Demo 种子** | 无真实用户流量、无真实知识库；LLM 输出为确定性 Mock。工程方法可迁移，但**不能回答"真实业务效果如何"** |
| LLM-as-Judge | **有真实 LLM 路径，默认降级** | `EvalService.ts` / `judge_chain.py` 在配置真实 Key 时走 LLM 打分（`judgeMode: 'llm'`）；无 Key / Mock 模式下降级为启发式（权重 0.4/0.3/0.2/0.1）。所有评测数字均在 Mock 降级下产出，仅用于同口径前后回归对比，不作绝对质量结论 |
| 会话摘要自动生成 | **已闭环**（`SummaryService`） | 在两引擎 assistant 消息落库后异步生成摘要写入 `conversations.summary`，下一轮由 `ContextBuilder` 注入；真实 Key 走 LLM、Mock 走提取式启发式，失败静默。5 个单测覆盖阈值/幂等/落库 |
| 引用覆盖率口径 | **已闭环**（`eval-citation-recall.json`） | 黄金集知识类用例补声明 `expected_citations`（文档名），Node/Python 两侧统一为"命中声明引用÷声明总数"同公式；实跑 citationRecall 从恒 0 → **1.0**，可比 |
| Redis 断点续跑端到端 | **已闭环**（`checkpointer-redis-resume.json`） | 配置 `REDIS_URL` 指向 Redis Stack 后，实例 A 落库、新实例 B 读断点并 resume 到 END 已实跑通过。留空 `REDIS_URL` 时仍降级内存，属默认配置选择而非功能缺失 |
| Jenkins 完整流水线 | **未跑完整 job** | 环境无 controller / Sonar / Registry；`verify-jenkins-stages.sh` 逐个真跑了各 stage 命令，证据 `jenkins-stages-local.json` 明确标注边界 |
| 向量数据库 | **未接入** | 当前 BM25 + 本地哈希向量，见第 3 节选型说明 |
| 100 并发真实混合检索 / SSE 长连接 | **未测** | 需真实 RAG 语料 + 向量库 + 完整 Agent 链路，见 `platform-service/docs/jvm-tuning.md`「诚实边界」表 |
| 部分文档中的量化数字 | **已补证** | `并行召回 1.80×` 的 `parallel-retrieval-bench.json` 已从 `ParallelRetrievalBenchIT` 的 surefire 报告提取入库；`Recall@3 = 100%` 属无独立出处的说法，已移除，改以 `eval-citation-recall.json` 的真实 citationRecall=1.0 作为引用命中证据 |
| Java 平台层链路 | **独立可选** | 需 `./mvnw package` + `observability` profile；主链路（server/web/ai-service）不依赖它 |

---

## 7. 文档索引

| 文档 | 内容 |
|---|---|
| [`docs/api-reference.md`](docs/api-reference.md) | REST / SSE 接口分组说明 |
| [`docs/agent-platform-dev-plan.md`](docs/agent-platform-dev-plan.md) | 分阶段设计与验收口径 |
| [`docs/sample-kb.md`](docs/sample-kb.md) | Demo 知识库语料（售后服务政策，5 条 FAQ） |
| [`docs/schema.sql`](docs/schema.sql) | Node 侧 24 表 DDL |
| [`docs/screenshots/`](docs/screenshots/) | 7 张功能截图（对话/工具/护栏/Trace/评测/Dashboard/知识库） |
| [`ai-service/README.md`](ai-service/README.md) | Python 服务启动、端点、双引擎切换 |
| [`platform-service/docs/jvm-tuning.md`](platform-service/docs/jvm-tuning.md) | JVM 参数、40 并发实测、**诚实边界（未测项）** |
| [`platform-service/docs/schema-mapping.md`](platform-service/docs/schema-mapping.md) | Java 侧表映射 |
| [`server/reports/engine-comparison.md`](server/reports/engine-comparison.md) | 双引擎对比 + 口径说明 |

在线演示站点由 `.github/workflows/pages.yml` 部署；CI 全绿状态见仓库 Actions。简历/面试引用时建议以「问题 → 方案 → 踩坑 → 证据」为主线叙述，先讲**可观测、可评测、可复现**如何解决，再展开三语言分工。
