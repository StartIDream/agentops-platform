import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDb } from '../../src/db/client.js';
import { bm25Index } from '../../src/core/rag/BM25Index.js';
import { EvalService } from '../../src/core/eval/EvalService.js';

const service = new EvalService();

beforeAll(() => {
  initDb();
  bm25Index.rebuild(); // 评测 CLI 同样在启动时重建 BM25 内存索引
});
afterAll(() => db.close());

describe('引用覆盖率口径闭环', () => {
  it('种子黄金集为知识类用例声明 expected_citations', () => {
    const ds = service.createDataset(
      'demo',
      { name: '引用覆盖率测试集', agentId: 'ag_support_demo', seed: true },
      null,
    );
    const cases = service.listCases('demo', ds.id);
    const withCitations = cases.filter((c) => {
      const row = db
        .prepare('SELECT expected_citations FROM eval_cases WHERE id = ?')
        .get(c.id) as {
        expected_citations: string;
      };
      const arr = JSON.parse(row.expected_citations || '[]') as string[];
      return arr.length > 0;
    });
    expect(withCitations.length).toBeGreaterThan(0);
    const row = db
      .prepare('SELECT expected_citations FROM eval_cases WHERE id = ?')
      .get(withCitations[0].id) as { expected_citations: string };
    expect(JSON.parse(row.expected_citations)).toContain('售后 FAQ 手册');
  });

  it('addCase 保留 expected_citations 到库（分母可非零）', () => {
    const ds = service.createDataset(
      'demo',
      { name: '引用覆盖率写入集', agentId: 'ag_support_demo', seed: false },
      null,
    );
    service.addCase('demo', ds.id, {
      inputText: '退款多久到账',
      expectedOutput: '1-3 个工作日',
      expectedCitations: ['售后 FAQ 手册'],
      tags: ['multi_turn', 'golden'],
    });
    const row = db
      .prepare('SELECT expected_citations FROM eval_cases WHERE dataset_id = ? LIMIT 1')
      .get(ds.id) as { expected_citations: string };
    expect(JSON.parse(row.expected_citations)).toEqual(['售后 FAQ 手册']);
  });
});
