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

  const versionCols = db.prepare('PRAGMA table_info(agent_versions)').all() as Array<{ name: string }>;
  if (!versionCols.some((c) => c.name === 'rag_config')) {
    db.exec("ALTER TABLE agent_versions ADD COLUMN rag_config TEXT NOT NULL DEFAULT '{}'");
    console.log('[db] migration: added agent_versions.rag_config');
  }

  // 种子数据里的占位模型跟随 DEFAULT_MODEL，避免切换供应商后调用不存在的模型
  if (config.defaultModel && config.defaultModel !== 'gpt-4o-mini') {
    const res = db.prepare("UPDATE agents SET model_name = ? WHERE model_name = 'gpt-4o-mini'")
      .run(config.defaultModel);
    if (res.changes > 0) {
      console.log(`[db] migration: synced ${res.changes} agent(s) to model ${config.defaultModel}`);
    }
  }

  // 旧版本漏算用户消息，启动时按实际消息数校准会话计数
  db.exec(`UPDATE conversations SET message_count = (
    SELECT COUNT(*) FROM messages WHERE messages.conversation_id = conversations.id
  ) WHERE message_count != (SELECT COUNT(*) FROM messages WHERE messages.conversation_id = conversations.id)`);
}

/** 启动时执行 schema.sql（CREATE TABLE IF NOT EXISTS，幂等） */
export function initDb(): void {
  const sql = fs.readFileSync(config.schemaPath, 'utf-8');
  db.exec(sql);
  migrate();
  console.log(`[db] initialized at ${config.dbPath}`);
}
