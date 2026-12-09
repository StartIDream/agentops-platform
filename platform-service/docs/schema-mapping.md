# Node SQLite ↔ Java MySQL 表结构映射与一致性说明

阶段 C 验收项要求「MySQL 24 表迁移完成且数据一致性比对通过」。本文说明**真实验证边界**，不夸大。

## 24 表覆盖情况

Node `server/src/db/schema.sql` 的 24 张业务表，在 Java 侧由两个 Flyway 迁移共同覆盖：

| Java 迁移 | 表数 | 覆盖方式 |
|---|---|---|
| `V1__init.sql` | 6 | 4 张与 Node 同名（users / api_keys / audit_logs / review_queue）+ 2 张 Java 业务底座特有（agent_configs / message_idempotency） |
| `V2__node_tables.sql` | 20 | 从 Node DDL **自动生成**（`observability/scripts/gen_schema_v2.py`），列名逐列对齐 |
| `V3__prompt_experiments.sql` | 4 | Prompt 实验室（`prompt_templates` / `prompt_versions` / `prompt_experiments` / `prompt_scores`），从 Python `ai-service/app/prompts/store.py` 的 SQLite schema 迁为 MySQL 8 |

合计 V1+V2 覆盖 **24 张 Node 表全覆盖**，`SchemaConsistencyTest.node24TablesCoveredByJavaMigrations` 自动断言；V3 另补 4 张 Prompt 表，真实 MySQL 8 上 V1+V2+V3 共建成 **30 表**，`SchemaConsistencyTest.promptTablesMatchPythonStoreAndH2` 断言 Python 声明的四表在 MySQL/H2 中列集合一致（`observability/scripts/verify-infra.sh` 用真实容器复验）。

## 一致性比对的两个层次（诚实区分）

1. **V2 的 20 张表**：由脚本解析 Node DDL 生成，列集合**逐列一致**。SQLite `CHECK` / `FOREIGN KEY` 约束按设计下沉到应用层（Java 责任链护栏 + Node 校验器），迁移只保留列与主键。`SchemaConsistencyTest.generatedTablesHaveSameColumns` 自动断言。

2. **V1 的 4 张同名表**：**不是逐列相同**，是两套独立业务模型的合理分歧：
   - Node `users.status` 是 `TEXT('active'/'disabled')`，Java 侧是 `TINYINT(1/0)`（Java 登录 SQL `status = 1` 依赖此类型）。已补齐 `display_name` / `email` / `last_login_at` 三列。
   - Node `api_keys` 用 `key_prefix/scopes/rate_limit/quota_daily` 做配额；Java `api_keys` 用 `key_hash/role/revoked/expires_at` 做鉴权，是 BFF 网关视角。
   - Node `audit_logs` 用 `actor_id/actor_type/resource_type/resource_id/ip/user_agent/before/after` 做字段级审计；Java `audit_logs` 用 `actor/action/resource/detail/risk_level` 做事件级审计。
   - Node `review_queue` 用 `conversation_id/message_id/type/risk_level/title/payload/reviewer_id/review_note/resolved_at`；Java 侧用 `trace_id/tool_calls/status/reviewer/decision`，是人工确认队列视角。

   **结论**：这两套表在同一数据库中共存但语义不同，数据**不做双向同步**。若未来要统一，需先统一领域模型，属于独立的重构，不在本次阶段 C 范围。

## H2 与 MySQL 对齐

`h2-schema.sql`（V1 对应）+ `h2-schema-v2.sql`（V2 对应）+ `h2-schema-v3.sql`（V3 对应）用于本地/CI 无 MySQL 时的等价验证，去掉 MySQL 专有 `ENGINE=InnoDB` 语法。`SchemaConsistencyTest.h2SchemaMatchesMysqlMigration` 断言 V2 两者表集合一致；`promptTablesMatchPythonStoreAndH2` 断言 V3 的 MySQL/H2 表集合一致且与 Python store.py 列对齐。

## 重新生成

Node schema 变更后，运行：

```bash
python observability/scripts/gen_schema_v2.py
```

会自动重写 `V2__node_tables.sql` 和 `h2-schema-v2.sql`；若出现新表/新列，测试会同步反映。
