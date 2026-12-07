import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const testDir = mkdtempSync(path.join(tmpdir(), 'agent-platform-vitest-'));
process.env.DB_PATH = path.join(testDir, 'test.db');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'vitest-jwt-secret';
process.env.OPENAI_API_KEY = '';
process.env.OPENAI_BASE_URL = '';
process.env.USE_MOCK_LLM = 'true';

afterAll(async () => {
  // Windows 上 better-sqlite3 连接未关闭会导致临时库文件被占用，删除失败（EBUSY）
  const { db } = await import('../src/db/client.js');
  if (db.open) db.close();
  rmSync(testDir, { recursive: true, force: true });
});
