import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/index.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

/** 轻量迁移：给已存在的旧库补列（CREATE TABLE IF NOT EXISTS 不会改已有表） */
function migrate(): void {
  const cols = db.prepare('PRAGMA table_info(tool_executions)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'idempotency_key')) {
    db.exec('ALTER TABLE tool_executions ADD COLUMN idempotency_key TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_tool_exec_idem ON tool_executions(idempotency_key)');
    console.log('[db] migration: added tool_executions.idempotency_key');
  }

  const versionCols = db.prepare('PRAGMA table_info(agent_versions)').all() as Array<{
    name: string;
  }>;
  if (!versionCols.some((c) => c.name === 'rag_config')) {
    db.exec("ALTER TABLE agent_versions ADD COLUMN rag_config TEXT NOT NULL DEFAULT '{}'");
    console.log('[db] migration: added agent_versions.rag_config');
  }

  // 种子数据里的占位模型跟随 DEFAULT_MODEL，避免切换供应商后调用不存在的模型
  if (config.defaultModel && config.defaultModel !== 'gpt-4o-mini') {
    const res = db
      .prepare("UPDATE agents SET model_name = ? WHERE model_name = 'gpt-4o-mini'")
      .run(config.defaultModel);
    if (res.changes > 0) {
      console.log(`[db] migration: synced ${res.changes} agent(s) to model ${config.defaultModel}`);
    }
  }

  // 旧版本漏算用户消息，启动时按实际消息数校准会话计数
  db.exec(`UPDATE conversations SET message_count = (
    SELECT COUNT(*) FROM messages WHERE messages.conversation_id = conversations.id
  ) WHERE message_count != (SELECT COUNT(*) FROM messages WHERE messages.conversation_id = conversations.id)`);

  seedDemoRag();
}

/**
 * 补齐 Demo 知识库种子：活跃版本（启用 RAG）+ FAQ 文档与分块。
 * 没有这一步时，评测 Agent 无活跃版本、知识库无 chunk，RAG 链路在真实后端
 * 完全不会被激活（前端演示数据有，但后端 seed 缺失），导致评测门禁假失败。
 * 全部使用 INSERT OR IGNORE / 条件更新，保证幂等且不覆盖用户后续配置。
 */
function seedDemoRag(): void {
  const hasActive = db
    .prepare("SELECT 1 FROM agent_versions WHERE agent_id = 'ag_support_demo' AND is_active = 1")
    .get();
  if (hasActive) return;

  const chunks: Array<[string, string, string]> = [
    [
      'chunk_seed_1',
      '## 一、退换货规则\n\n签收后 7 天内支持无理由退货，商品需保持完好、配件齐全。生鲜、定制类商品不支持无理由退货。质量问题导致的退换货，运费由平台承担。',
      '一、退换货规则',
    ],
    [
      'chunk_seed_2',
      '## 二、退款时效\n\n退款审核通过后，款项将原路退回，一般 1-3 个工作日到账；银行卡渠道可能延迟至 5 个工作日。订单未发货时申请退款，通常 2 小时内完成审核并原路退回。',
      '二、退款时效',
    ],
    [
      'chunk_seed_3',
      '## 三、发票说明\n\n订单完成后 30 天内可申请开票，支持电子普票与增值税专用发票。电子发票可在订单详情页「申请发票」入口自助开具，通常在 24 小时内发送到预留邮箱。专票需提供公司名称、纳税人识别号。',
      '三、发票说明',
    ],
    [
      'chunk_seed_4',
      '## 四、运费规则\n\n普通会员单笔满 99 元包邮，未满收取 8 元运费；黄金及以上会员全场包邮。偏远地区加收 5 元。',
      '四、运费规则',
    ],
    [
      'chunk_seed_5',
      '## 五、保修与会员\n\n保修期自签收之日起计算，默认为 12 个月。人为损坏不在免费保修范围内。金卡会员享有专属客服、免运费、生日礼包等权益。会员积分可用于抵扣订单金额，100 积分抵扣 1 元，有效期 12 个月。',
      '五、保修与会员',
    ],
  ];

  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO agent_versions
      (id, agent_id, tenant_id, version_no, system_prompt, tools_config, rag_config, model_config, is_active, published_at, created_at)
      VALUES ('av_support_seed', 'ag_support_demo', 'demo', 1, ?, ?, ?, '{}', 1, datetime('now'), datetime('now'))`,
    ).run(
      '你是一名专业售后客服助手，基于知识库内容准确回答用户问题，不确定时建议联系人工客服。',
      JSON.stringify([
        { name: 'query_order', enabled: true },
        { name: 'apply_refund', enabled: true },
        { name: 'search_knowledge', enabled: true },
      ]),
      JSON.stringify({
        enabled: true,
        knowledgeBaseIds: ['kb_faq_demo'],
        topK: 5,
        threshold: 0.65,
      }),
    );

    db.prepare(
      `INSERT OR IGNORE INTO documents
      (id, knowledge_base_id, tenant_id, name, file_type, file_size, status, chunk_count, created_at, updated_at)
      VALUES ('doc_faq_seed', 'kb_faq_demo', 'demo', '售后 FAQ 手册', 'md', 2048, 'ready', ?, datetime('now'), datetime('now'))`,
    ).run(chunks.length);

    const insChunk = db.prepare(`INSERT OR IGNORE INTO chunks
      (id, knowledge_base_id, document_id, tenant_id, content, chunk_index, token_count, metadata, embedding_model, created_at)
      VALUES (?, 'kb_faq_demo', 'doc_faq_seed', 'demo', ?, ?, ?, ?, 'local-hash-256', datetime('now'))`);
    chunks.forEach(([id, content, heading], i) =>
      insChunk.run(id, content, i, Math.ceil(content.length / 2), JSON.stringify({ heading })),
    );

    db.prepare(
      "UPDATE knowledge_bases SET doc_count = 1, chunk_count = ?, status = 'ready' WHERE id = 'kb_faq_demo'",
    ).run(chunks.length);
  })();
  console.log('[db] migration: seeded Demo RAG (active version + 5 FAQ chunks)');
}

/** 启动时执行 schema.sql（CREATE TABLE IF NOT EXISTS，幂等） */
export function initDb(): void {
  const sql = fs.readFileSync(config.schemaPath, 'utf-8');
  db.exec(sql);
  migrate();
  console.log(`[db] initialized at ${config.dbPath}`);
}
