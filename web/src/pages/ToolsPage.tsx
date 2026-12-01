import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Dialog, Tag, Textarea, message, Switch } from 'tdesign-react';
import { api } from '../api';
import type { ToolExecRecord, ToolRecord } from '../types';

const SAMPLE_ARGS: Record<string, Record<string, unknown>> = {
  query_order: { order_id: '202411001' },
  apply_refund: { order_id: '202411001', amount: 299, reason: '不想要了' },
  calculate: { expression: '(299 + 50) * 0.9' },
};

export default function ToolsPage() {
  const navigate = useNavigate();
  const [tools, setTools] = useState<ToolRecord[]>([]);
  const [executions, setExecutions] = useState<ToolExecRecord[]>([]);
  const [testTool, setTestTool] = useState<ToolRecord | null>(null);
  const [testArgs, setTestArgs] = useState('{}');
  const [testResult, setTestResult] = useState<unknown>(null);
  const [testing, setTesting] = useState(false);
  const [savingIds, setSavingIds] = useState<string[]>([]);
  const pendingRef = useRef(new Set<string>());

  /** 同一时刻只保留一条提示，避免快速切换时提示层层堆叠 */
  function notify(text: string, isError = false) {
    message.closeAll();
    if (isError) message.error(text);
    else message.success(text, 1500);
  }

  function load() {
    api.listTools().then(setTools).catch((e) => message.error(e.message));
    api.listToolExecutions().then((r) => setExecutions(r.list)).catch(() => {});
  }
  useEffect(() => { load(); }, []);

  async function toggleEnabled(tool: ToolRecord, enabled: boolean) {
    // 用 ref 同步判断，避免同一工具的并发请求互相覆盖
    if (pendingRef.current.has(tool.id)) return;
    pendingRef.current.add(tool.id);
    setSavingIds(Array.from(pendingRef.current));
    const snapshot = tools;
    // 乐观更新：开关与标签立即响应，不等接口返回
    setTools((list) => list.map((t) => (t.id === tool.id ? { ...t, enabled: enabled ? 1 : 0 } : t)));
    try {
      await api.updateTool(tool.id, { enabled });
      notify(enabled ? '工具已启用' : '工具已停用');
      load();
    } catch (e) {
      setTools(snapshot);
      notify((e as Error).message, true);
    } finally {
      pendingRef.current.delete(tool.id);
      setSavingIds(Array.from(pendingRef.current));
    }
  }

  async function runTest() {
    if (!testTool) return;
    setTesting(true);
    setTestResult(null);
    try {
      const args = JSON.parse(testArgs);
      const res = await api.testTool(testTool.id, args);
      setTestResult(res);
      load();
    } catch (e) {
      setTestResult({ error: (e as Error).message });
    } finally {
      setTesting(false);
    }
  }

  function openTest(tool: ToolRecord) {
    setTestTool(tool);
    setTestResult(null);
    let sample: Record<string, unknown> = {};
    try {
      const schema = JSON.parse(tool.schema_json);
      sample = Object.fromEntries((schema.required ?? []).map((k: string) => [k, '']));
    } catch { /* ignore */ }
    setTestArgs(JSON.stringify(SAMPLE_ARGS[tool.name] ?? sample, null, 2));
  }

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>工具系统</h1>
          <p>Function Calling 工具注册表 · 参数校验 · 幂等 · 人工确认 · MCP 扩展</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="outline" onClick={() => navigate('/review')}>人工确认队列</Button>
          <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
        </div>
      </header>

      <div className="tool-layout">
        <div>
          <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>已注册工具（{tools.length}）</h2>
          <div className="tool-grid">
            {tools.map((tool) => (
              <Card key={tool.id} title={tool.display_name} subtitle={tool.name}>
                <div className="tool-card-body">
                  <p className="tool-desc">{tool.description}</p>
                  <div className="agent-tags">
                    <Tag size="small" variant="outline">{tool.source}</Tag>
                    {tool.require_confirmation === 1 && <Tag size="small" theme="warning">敏感操作</Tag>}
                    <Tag size="small" theme={tool.enabled ? 'success' : 'default'}>{tool.enabled ? '已启用' : '已停用'}</Tag>
                  </div>
                  <div style={{ fontSize: 12, color: '#646a73' }}>
                    超时 {tool.timeout_ms}ms · 更新于 {new Date(tool.created_at).toLocaleDateString()}
                  </div>
                  <div className="tool-actions">
                    <Button size="small" variant="outline" onClick={() => openTest(tool)}>测试运行</Button>
                    <Switch
                      value={!!tool.enabled}
                      loading={savingIds.includes(tool.id)}
                      onChange={(v) => toggleEnabled(tool, !!v)}
                    />
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>

        <div>
          <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>最近执行记录（{executions.length}）</h2>
          <Card>
            <div className="exec-list">
              {executions.slice(0, 20).map((e) => (
                <div key={e.id} className="exec-row">
                  <div className="exec-head">
                    <code>{e.tool_name}</code>
                    <Tag size="small" theme={
                      e.status === 'success' ? 'success' : e.status === 'cached' ? 'primary'
                        : e.status === 'rejected' ? 'warning' : 'danger'
                    }>{e.status}</Tag>
                    <span className="exec-time">{new Date(e.created_at).toLocaleTimeString()}</span>
                  </div>
                  <div className="exec-args">{e.arguments.slice(0, 100)}</div>
                </div>
              ))}
              {!executions.length && <p className="empty-hint">暂无执行记录，去对话页触发工具调用或在上方测试运行</p>}
            </div>
          </Card>
        </div>
      </div>

      <Dialog
        visible={!!testTool}
        header={`测试工具：${testTool?.display_name ?? ''}`}
        onClose={() => setTestTool(null)}
        footer={false}
        width={600}
      >
        <div className="test-dialog">
          <label>参数（JSON）</label>
          <Textarea value={testArgs} onChange={(v) => setTestArgs(String(v))} autosize={{ minRows: 4 }} />
          <Button theme="primary" loading={testing} onClick={runTest}>运行测试</Button>
          {testResult !== null && (
            <div className="test-result">
              <strong>执行结果</strong>
              <pre>{JSON.stringify(testResult, null, 2)}</pre>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
