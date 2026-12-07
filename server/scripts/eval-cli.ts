/**
 * CI 评测门禁：npm run eval
 * 用法：npm run eval -- --agent ag_support_demo --threshold 0.7
 * 退出码：0 = 通过；1 = 低于门禁阈值（可直接接入 CI）
 */
import fs from 'node:fs';
import path from 'node:path';
import { db, initDb } from '../src/db/client.js';
import { bm25Index } from '../src/core/rag/BM25Index.js';
import { evalService } from '../src/core/eval/EvalService.js';

function arg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

initDb();
bm25Index.rebuild();

const tenantId = arg('--tenant', 'demo');
const agentId = arg('--agent', 'ag_support_demo');
const datasetName = arg('--dataset', '售后客服黄金测试集');
const threshold = Number(arg('--threshold', '0.7'));

let dataset = db
  .prepare('SELECT * FROM eval_datasets WHERE tenant_id = ? AND name = ?')
  .get(tenantId, datasetName) as { id: string } | undefined;
if (!dataset) {
  console.log(`[eval-cli] 未找到数据集「${datasetName}」，自动创建种子集`);
  dataset = evalService.createDataset(
    tenantId,
    { name: datasetName, agentId, seed: true },
    null,
  ) as { id: string };
}

console.log(`[eval-cli] 运行评测：dataset=${dataset.id} agent=${agentId} threshold=${threshold}`);
const summary = await evalService.run(tenantId, dataset.id, agentId, { passThreshold: threshold });
const report = evalService.exportReport(tenantId, summary.id);

// getRun 返回数据库行：metrics 为 JSON 字符串（前端接口同样按字符串解析）
const metrics: Record<string, number> =
  typeof summary.metrics === 'string'
    ? (JSON.parse(summary.metrics) as Record<string, number>)
    : summary.metrics;

const outDir = path.resolve(process.cwd(), 'reports');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'eval-latest.md'), report, 'utf-8');
fs.writeFileSync(
  path.join(outDir, 'eval-latest.json'),
  JSON.stringify({ ...summary, metrics }, null, 2),
  'utf-8',
);

console.log(report);
console.log(`[eval-cli] 报告已写入 ${outDir}`);

if ((metrics.passRate ?? 0) < threshold) {
  console.error(
    `[eval-cli] ❌ 门禁未通过：通过率 ${((metrics.passRate ?? 0) * 100).toFixed(1)}% < ${(threshold * 100).toFixed(1)}%`,
  );
  db.close();
  process.exit(1);
}
console.log('[eval-cli] ✅ 评测门禁通过');
db.close();
