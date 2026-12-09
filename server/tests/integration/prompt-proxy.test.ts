import { afterEach, describe, expect, it, vi } from 'vitest';
import jwtLib from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { config } from '../../src/config/index.js';

const app = createApp();
// 直接签发测试 JWT，避免依赖种子账号密码
const jwt = jwtLib.sign(
  { id: 'user_test', tenantId: 'default', username: 'tester', role: 'owner' },
  config.jwtSecret,
  { expiresIn: '1h' },
);

afterEach(() => vi.restoreAllMocks());

function mockUpstream(status: number, body: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

describe('Prompt 实验室代理路由（阶段 B 补齐）', () => {
  it('需要 JWT 鉴权', async () => {
    const res = await request(app).get('/api/v1/prompts/templates');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe(40101);
  });

  it('映射 /api/v1 → /v1 并把 Python 裸 JSON 包装为 {code:0,data}', async () => {
    const fetchSpy = mockUpstream(200, { list: [{ id: 1, name: 'rag_answer' }] });
    const res = await request(app)
      .get('/api/v1/prompts/templates?scene=rag')
      .set('Authorization', `Bearer ${jwt}`);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data.list[0].name).toBe('rag_answer');
    // 路径与 query 均原样透传
    const url = String(fetchSpy.mock.calls[0][0]);
    expect(url).toMatch(/\/v1\/prompts\/templates\?scene=rag$/);
  });

  it('透传 POST body 与 traceparent', async () => {
    const fetchSpy = mockUpstream(200, { id: 9, name: 'lab_tpl' });
    const res = await request(app)
      .post('/api/v1/prompts/templates')
      .set('Authorization', `Bearer ${jwt}`)
      .set('traceparent', '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')
      .send({ name: 'lab_tpl', scene: 'custom' });
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('lab_tpl');
    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ name: 'lab_tpl', scene: 'custom' });
    expect(String((init.headers as Record<string, string>).traceparent)).toContain(
      '4bf92f3577b34da6a3ce929d0e0e4736',
    );
  });

  it('Python 4xx 错误转为统一错误码', async () => {
    mockUpstream(400, { detail: 'name 必填' });
    const res = await request(app)
      .post('/api/v1/prompts/templates')
      .set('Authorization', `Bearer ${jwt}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(50003);
    expect(res.body.message).toContain('name 必填');
  });

  it('ai-service 不可用时返回 502 而非白屏', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    const res = await request(app).get('/api/v1/experiments').set('Authorization', `Bearer ${jwt}`);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe(50002);
  });
});
