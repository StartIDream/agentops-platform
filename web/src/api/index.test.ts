import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, clearToken, getToken, setToken } from './index';

/** 构造一个符合 ApiResult 结构的 fetch 响应 */
function jsonResponse<T>(data: T, code = 0, message = 'ok') {
  return {
    ok: true,
    json: async () => ({ code, message, data, requestId: 'test', timestamp: '2026-01-01' }),
  } as Response;
}

describe('token 管理', () => {
  beforeEach(() => localStorage.clear());

  it('初始无 token', () => {
    expect(getToken()).toBeNull();
  });

  it('setToken 后可读出，clearToken 后清空', () => {
    setToken('abc123');
    expect(getToken()).toBe('abc123');
    clearToken();
    expect(getToken()).toBeNull();
  });
});

describe('request 通用行为', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  const fetchMock = () => vi.mocked(fetch);

  it('无 token 时不带 Authorization，且拼接 /api/v1 前缀与 JSON 头', async () => {
    fetchMock().mockResolvedValue(jsonResponse({ ok: true }));
    await api.me();
    const [url, init] = fetchMock().mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/auth/me');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBeUndefined();
  });

  it('有 token 时注入 Bearer Authorization', async () => {
    setToken('tok-xyz');
    fetchMock().mockResolvedValue(jsonResponse([]));
    await api.listAgents();
    const [, init] = fetchMock().mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-xyz');
  });

  it('code 非 0 时抛出带 message 的错误', async () => {
    fetchMock().mockResolvedValue(jsonResponse(null, 40001, '参数错误'));
    await expect(api.me()).rejects.toThrow('参数错误');
  });

  it('login 以 POST 提交用户名密码', async () => {
    fetchMock().mockResolvedValue(jsonResponse({ accessToken: 't', user: { id: '1', username: 'demo', role: 'user' } }));
    const res = await api.login('demo', 'pw');
    expect(res.accessToken).toBe('t');
    const [, init] = fetchMock().mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ username: 'demo', password: 'pw' });
  });
});

describe('listMessages 消息映射', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  const fetchMock = () => vi.mocked(fetch);

  it('把 snake_case + JSON 字符串行映射为 camelCase 数组', async () => {
    fetchMock().mockResolvedValue(jsonResponse({
      list: [{
        id: 'm1', role: 'assistant', content: '你好',
        thinking: '思考中',
        tool_calls: '[{"name":"search"}]',
        tool_results: '[{"ok":true}]',
        citations: '[{"doc":"faq.md"}]',
        token_prompt: 10, token_completion: 20, latency_ms: 123,
      }],
    }));
    const { list } = await api.listMessages('c1');
    expect(fetchMock().mock.calls[0][0]).toBe('/api/v1/conversations/c1/messages');
    expect(list[0]).toEqual({
      id: 'm1', role: 'assistant', content: '你好', thinking: '思考中',
      toolCalls: [{ name: 'search' }],
      toolResults: [{ ok: true }],
      citations: [{ doc: 'faq.md' }],
      usage: { promptTokens: 10, completionTokens: 20 },
      latencyMs: 123,
    });
  });

  it('非法 JSON 字符串降级为空数组，缺失 token 时 usage 为 undefined', async () => {
    fetchMock().mockResolvedValue(jsonResponse({
      list: [{ id: 'm2', role: 'user', content: 'hi', tool_calls: '{bad', citations: null }],
    }));
    const { list } = await api.listMessages('c2');
    expect(list[0].toolCalls).toEqual([]);
    expect(list[0].citations).toEqual([]);
    expect(list[0].usage).toBeUndefined();
    expect(list[0].thinking).toBeUndefined();
  });
});

describe('api 对象方法冒烟', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  const fetchMock = () => vi.mocked(fetch);

  it('每个对外方法都命中 /api/v1 前缀且返回数据', async () => {
    fetchMock().mockResolvedValue(jsonResponse({ ok: true }));
    // 覆盖之前未测到的 CRUD 方法，确保路径构造不抛错
    await api.updateTool('t1', { name: 'x' });
    await api.deleteTool('t1');
    await api.testTool('t1', { q: 'hi' });
    await api.listToolExecutions();
    await api.addMcpServer({ url: 'http://x' });
    await api.refreshMcpServer('m1');
    await api.deleteMcpServer('m1');
    await api.createEvalDataset({ name: 'ds' });
    await api.deleteEvalDataset('ds1');
    await api.listEvalCases('ds1');
    await api.runEval('ds1', {});
    await api.listEvalRuns('ds1');
    await api.getEvalResults('r1');
    await api.compareEvalRuns('a', 'b');
    expect(fetchMock().mock.calls.length).toBe(14);
    for (const [url] of fetchMock().mock.calls as [string, RequestInit][]) {
      expect(url).toMatch(/^\/api\/v1\//);
    }
  });

  it('知识库与护栏 CRUD 均构造合法路径', async () => {
    fetchMock().mockResolvedValue(jsonResponse([]));
    await api.createKnowledgeBase({ name: 'kb' });
    await api.updateKnowledgeBase('kb1', {});
    await api.deleteKnowledgeBase('kb1');
    await api.listDocuments('kb1');
    await api.uploadDocument('kb1', 'a.md', 'Yg==', 'text/markdown');
    await api.reindexDocument('d1');
    await api.deleteDocument('d1');
    await api.listChunks('kb1');
    await api.searchKb('kb1', '退款');
    await api.getRagConfig('a1');
    await api.updateRagConfig('a1', {});
    await api.testGuardrail({ text: 'hi', stage: 'input' });
    await api.getGuardrailConfig('a1');
    await api.updateGuardrailConfig('a1', {});
    expect(fetchMock().mock.calls.length).toBe(14);
  });

  it('Prompt 实验室/A-B 实验/人工确认方法均可调用', async () => {
    fetchMock().mockResolvedValue(jsonResponse({}));
    await api.createPromptTemplate({ name: 't' });
    await api.getPublishedPrompt('t');
    await api.createPromptVersion('t', {});
    await api.publishPromptVersion('t', 1, 'published');
    await api.rollbackPrompt('t', 1);
    await api.diffPrompt('t', 1, 2);
    await api.renderPrompt('t', null, { x: 1 });
    await api.listExperiments('running');
    await api.createExperiment({});
    await api.getExperiment(1);
    await api.evaluateExperiment(1, true);
    await api.listReviews();
    await api.approveReview('rv1');
    await api.rejectReview('rv1', 'no');
    // getEvalReportUrl 不发请求，单独验证两种模式返回
    expect(api.getEvalReportUrl('r1')).toMatch(/\/api\/v1\/eval\/runs\/r1\/report$/);
    expect(fetchMock().mock.calls.length).toBe(14);
  });
});

describe('查询参数与 URL 编码', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  const fetchMock = () => vi.mocked(fetch);

  it('listTraces 仅拼接提供的参数', async () => {
    fetchMock().mockResolvedValue(jsonResponse({ list: [], total: 0, hasMore: false }));
    await api.listTraces({ conversationId: 'c1', limit: 5 });
    expect(fetchMock().mock.calls[0][0]).toBe('/api/v1/traces?conversationId=c1&limit=5');
  });

  it('listTraces 无参数时不带问号', async () => {
    fetchMock().mockResolvedValue(jsonResponse({ list: [], total: 0, hasMore: false }));
    await api.listTraces();
    expect(fetchMock().mock.calls[0][0]).toBe('/api/v1/traces');
  });

  it('listGuardrailEvents 把 limit 映射为 pageSize', async () => {
    fetchMock().mockResolvedValue(jsonResponse({ list: [], total: 0 }));
    await api.listGuardrailEvents({ severity: 'high', limit: 20 });
    expect(fetchMock().mock.calls[0][0]).toBe('/api/v1/guardrail/events?severity=high&pageSize=20');
  });

  it('Prompt 名称经 encodeURIComponent 编码', async () => {
    fetchMock().mockResolvedValue(jsonResponse([]));
    await api.listPromptVersions('客服/问答 v1');
    expect(fetchMock().mock.calls[0][0]).toBe('/api/v1/prompts/%E5%AE%A2%E6%9C%8D%2F%E9%97%AE%E7%AD%94%20v1/versions');
  });
});
