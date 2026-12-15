import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDb } from '../../src/db/client.js';
import { EvalService } from '../../src/core/eval/EvalService.js';
import { ApiError } from '../../src/types/index.js';

const service = new EvalService();

beforeAll(() => initDb());
afterAll(() => db.close());

describe('EvalService 数据集与用例 CRUD', () => {
  it('createDataset 拒绝空名称', () => {
    expect(() => service.createDataset('demo', { name: '   ' }, null)).toThrow(ApiError);
  });

  it('createDataset 默认按种子生成用例，seed:false 时不生成', () => {
    const seeded = service.createDataset('demo', { name: 'CRUD 种子集' }, null);
    expect(service.listCases('demo', seeded.id).length).toBeGreaterThan(0);

    const empty = service.createDataset('demo', { name: 'CRUD 空集', seed: false }, null);
    expect(service.listCases('demo', empty.id)).toHaveLength(0);
  });

  it('createDataset 拒绝重名', () => {
    service.createDataset('demo', { name: 'CRUD 唯一集', seed: false }, null);
    expect(() => service.createDataset('demo', { name: 'CRUD 唯一集', seed: false }, null)).toThrow(
      /已存在/,
    );
  });

  it('addCase / deleteCase 维护用例数量', () => {
    const ds = service.createDataset('demo', { name: 'CRUD 用例集', seed: false }, null);
    const created = service.addCase('demo', ds.id, {
      inputText: '测试输入',
      expectedOutput: '测试输出',
      difficulty: 'easy',
      tags: ['smoke'],
    } as never);
    expect(service.listCases('demo', ds.id)).toHaveLength(1);

    expect(service.deleteCase('demo', created.id)).toEqual({ deleted: true });
    expect(service.listCases('demo', ds.id)).toHaveLength(0);
  });

  it('addCase 对不存在的数据集抛出 404', () => {
    expect(() => service.addCase('demo', 'ds_missing', { inputText: 'x' } as never)).toThrow(
      /数据集不存在/,
    );
  });

  it('deleteCase 对不存在的用例抛出 404', () => {
    expect(() => service.deleteCase('demo', 'ec_missing')).toThrow(/用例不存在/);
  });

  it('deleteDataset 拒绝不存在的租户数据集', () => {
    expect(() => service.deleteDataset('demo', 'ds_missing')).toThrow(/数据集不存在/);
  });

  it('listDatasets 返回包含新建数据集的列表', () => {
    service.createDataset('demo', { name: 'CRUD 列表集', seed: false }, null);
    const names = service.listDatasets('demo').map((d: { name: string }) => d.name);
    expect(names).toContain('CRUD 列表集');
  });
});

describe('EvalService 运行查询与报告', () => {
  it('getRun 不存在时抛出 404，getResults 同样校验运行存在', () => {
    expect(() => service.getRun('demo', 'er_missing')).toThrow(/评测运行不存在/);
    expect(() => service.getResults('demo', 'er_missing')).toThrow(/评测运行不存在/);
  });

  it('listRuns 可按数据集过滤', () => {
    const ds = service.createDataset('demo', { name: 'CRUD 运行集', seed: false }, null);
    const runs = service.listRuns('demo', ds.id);
    expect(Array.isArray(runs)).toBe(true);
  });

  it('run 对不存在的数据集/Agent 抛出 404', async () => {
    await expect(service.run('demo', 'ds_missing', 'ag_support_demo')).rejects.toThrow(
      /数据集不存在/,
    );
    await expect(service.run('demo', 'ds_support_v1', 'ag_missing')).rejects.toThrow(
      /Agent 不存在/,
    );
  });

  it('exportReport 生成含指标表与逐用例结果的 Markdown', () => {
    // 复用 eval-judge.test.ts 之外的独立运行记录，避免测试间依赖顺序
    const ds = service.createDataset('demo', { name: 'CRUD 报告集', seed: false }, null);
    const agentId = (
      db.prepare("SELECT id FROM agents WHERE tenant_id='demo' LIMIT 1").get() as { id: string }
    ).id;
    db.prepare(
      `INSERT INTO eval_runs (id, tenant_id, dataset_id, agent_id, name, status, total_cases, passed_cases, avg_score, metrics)
      VALUES ('er_report_crud', 'demo', ?, ?, '报告测试', 'success', 2, 1, 0.6, ?)`,
    ).run(ds.id, agentId, JSON.stringify({ passRate: 0.5, avgLatencyMs: 12, avgTokens: 40 }));
    db.prepare(
      `INSERT INTO eval_cases (id, dataset_id, tenant_id, input_text, expected_output)
      VALUES ('ec_report_crud', ?, 'demo', '输入|带管道符', '期望输出')`,
    ).run(ds.id);
    db.prepare(
      `INSERT INTO eval_results (id, run_id, case_id, tenant_id, output_text, overall_score, passed, judge_reason)
      VALUES ('erres_report_crud', 'er_report_crud', 'ec_report_crud', 'demo', '输出', 0.8, 1, '评语')`,
    ).run();

    const md = service.exportReport('demo', 'er_report_crud');
    expect(md).toContain('# 评测报告：报告测试');
    expect(md).toContain('通过率：**50.0%**');
    expect(md).toContain('| passRate | 0.5 |');
    expect(md).toContain('输入\\|带管道符');
    expect(md).toContain('## 逐用例结果');
  });
});
