import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Dialog, Input, InputNumber, Tag, Textarea, message, Tabs } from 'tdesign-react';
import { api } from '../api';
import type { EvalCase, EvalCompare, EvalDataset, EvalResult, EvalRun, JudgeScores } from '../types';

const { TabPanel } = Tabs;

function metricsOf(run: EvalRun | null): Record<string, number> {
  if (!run) return {};
  try { return JSON.parse(run.metrics || '{}') as Record<string, number>; } catch { return {}; }
}

function scoresOf(result: EvalResult): JudgeScores | null {
  try { return JSON.parse(result.scores || '{}') as JudgeScores; } catch { return null; }
}

/** tool_calls / citations 在库里是 JSON 字符串，展开时友好展示 */
function prettyList(raw: string): string {
  try {
    const v = JSON.parse(raw || '[]') as unknown;
    if (!Array.isArray(v) || !v.length) return '—';
    return v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('、');
  } catch { return raw || '—'; }
}

export default function EvalPage() {
  const navigate = useNavigate();
  const [datasets, setDatasets] = useState<EvalDataset[]>([]);
  const [datasetId, setDatasetId] = useState('');
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [agentId, setAgentId] = useState('ag_support_demo');
  const [threshold, setThreshold] = useState(0.6);
  const [running, setRunning] = useState(false);
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [selectedRun, setSelectedRun] = useState('');
  const [results, setResults] = useState<EvalResult[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const detailRowRef = useRef<HTMLTableRowElement>(null);
  const [compare, setCompare] = useState<EvalCompare | null>(null);
  const [runA, setRunA] = useState('');
  const [runB, setRunB] = useState('');
  const [createVisible, setCreateVisible] = useState(false);
  const [newName, setNewName] = useState('');
  const [caseVisible, setCaseVisible] = useState(false);
  const [caseInput, setCaseInput] = useState('');
  const [caseExpected, setCaseExpected] = useState('');

  const ds = datasets.find((d) => d.id === datasetId);
  const run = runs.find((r) => r.id === selectedRun) ?? null;
  const m = useMemo(() => metricsOf(run), [run]);

  function loadDatasets() {
    api.listEvalDatasets().then((list) => {
      setDatasets(list);
      if (!datasetId && list.length) setDatasetId(list[0].id);
    }).catch((e) => message.error(e.message));
    api.listAgents().then((list) => setAgents(list.map((a) => ({ id: a.id, name: a.name })))).catch(() => {});
  }

  function loadRuns(id?: string) {
    api.listEvalRuns(id).then((list) => {
      setRuns(list);
      if (!selectedRun && list.length) setSelectedRun(list[0].id);
      if (!runA && list.length > 1) { setRunA(list[1].id); setRunB(list[0].id); }
    }).catch(() => {});
  }

  useEffect(() => {
    if (!expanded) return;
    // 表格上方叠了多张卡片，展开靠下的行时详情容易落在视口之外；
    // 滚到「刚好可见」的位置，避免用户误以为点击没有生效
    const raf = requestAnimationFrame(() => {
      detailRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return () => cancelAnimationFrame(raf);
  }, [expanded]);

  useEffect(() => { loadDatasets(); loadRuns(); }, []);
  useEffect(() => { if (datasetId) api.listEvalCases(datasetId).then(setCases).catch(() => {}); }, [datasetId]);
  useEffect(() => {
    // 切换运行记录时重置展开态：否则旧的 id 可能不在新结果里，
    // 点「展开」看起来毫无反应
    setExpanded(null);
    if (selectedRun) api.getEvalResults(selectedRun).then(setResults).catch(() => setResults([]));
  }, [selectedRun]);

  async function createDataset() {
    if (!newName.trim()) return message.warning('请输入数据集名称');
    try {
      const created = await api.createEvalDataset({ name: newName.trim(), agentId, seed: true });
      message.success('评测集已创建（含 10 条种子用例）');
      setCreateVisible(false); setNewName('');
      await loadDatasets(); setDatasetId(created.id);
    } catch (e) { message.error((e as Error).message); }
  }

  async function addCase() {
    if (!caseInput.trim() || !datasetId) return message.warning('请输入用户问题');
    try {
      await api.addEvalCase(datasetId, {
        inputText: caseInput.trim(), expectedOutput: caseExpected.trim() || undefined,
        difficulty: 'medium', tags: [],
      });
      message.success('用例已添加');
      setCaseVisible(false); setCaseInput(''); setCaseExpected('');
      api.listEvalCases(datasetId).then(setCases);
    } catch (e) { message.error((e as Error).message); }
  }

  async function runEval() {
    if (!datasetId) return message.warning('请先选择评测集');
    setRunning(true);
    try {
      const created = await api.runEval(datasetId, { agentId, passThreshold: threshold });
      message.success(`评测完成：通过 ${created.passed_cases}/${created.total_cases}`);
      await loadRuns(datasetId);
      setSelectedRun(created.id);
    } catch (e) { message.error((e as Error).message); }
    finally { setRunning(false); }
  }

  async function doCompare() {
    if (!runA || !runB) return message.warning('请选择两个运行记录');
    try { setCompare(await api.compareEvalRuns(runA, runB)); }
    catch (e) { message.error((e as Error).message); }
  }

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>自动评测中心</h1>
          <p>黄金测试集 · LLM-as-Judge 四维打分 · 工具/引用指标 · A/B 回归对比 · CI 门禁</p>
        </div>
        <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
      </header>

      <Card title="评测控制台">
        <div className="eval-control">
          <label>评测集</label>
          <select className="rag-select" value={datasetId} onChange={(e) => setDatasetId(e.target.value)}>
            {datasets.map((d) => <option key={d.id} value={d.id}>{d.name}（{d.case_count} 用例）</option>)}
            {!datasets.length && <option value="">暂无评测集</option>}
          </select>
          <label>Agent</label>
          <select className="rag-select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            {!agents.length && <option value="ag_support_demo">智能客服助手</option>}
          </select>
          <label>通过阈值</label>
          <InputNumber value={threshold} min={0} max={1} step={0.05}
            onChange={(v) => setThreshold(Number(v) || 0.6)} />
          <Button theme="primary" loading={running} onClick={runEval}>运行评测</Button>
          <Button variant="outline" onClick={() => setCreateVisible(true)}>新建评测集</Button>
          <Button variant="outline" onClick={() => setCaseVisible(true)} disabled={!datasetId}>添加用例</Button>
        </div>
      </Card>

      <Tabs defaultValue="cases" style={{ marginTop: 18 }}>
        <TabPanel value="cases" label={`用例管理（${cases.length}）`}>
          <Card title={ds ? `评测集：${ds.name}` : '评测集'} subtitle="种子用例来自 docs/sample-kb.md 的售后政策知识">
            <div className="eval-case-list">
              {cases.map((c) => (
                <div key={c.id} className="eval-case-row">
                  <div>
                    <div className="eval-case-input">{c.input_text}</div>
                    <div className="eval-case-expected">期望：{c.expected_output ?? '—'}</div>
                  </div>
                  <div className="eval-case-actions">
                    <Tag size="small" variant="outline">{c.difficulty}</Tag>
                    {(() => { try { return (JSON.parse(c.tags) as string[]).map((t) => <Tag key={t} size="small">{t}</Tag>); } catch { return null; } })()}
                    <Button size="small" variant="text" theme="danger" onClick={async () => {
                      await api.deleteEvalCase(c.id); message.success('用例已删除');
                      api.listEvalCases(datasetId).then(setCases);
                    }}>删除</Button>
                  </div>
                </div>
              ))}
              {!cases.length && <p className="empty-hint">暂无用例，点击上方「添加用例」</p>}
            </div>
          </Card>
        </TabPanel>

        <TabPanel value="results" label={`运行结果（${runs.length}）`}>
          <div className="eval-result-layout">
            <Card title="运行历史" className="eval-run-list">
              {runs.map((r) => (
                <button key={r.id} className={`trace-item ${selectedRun === r.id ? 'active' : ''}`}
                  onClick={() => setSelectedRun(r.id)}>
                  <div className="trace-item-head">
                    <code>{r.id}</code>
                    <Tag size="small" theme={r.status === 'success' ? 'success' : 'warning'}>{r.status}</Tag>
                  </div>
                  <div className="trace-item-meta">
                    通过 {r.passed_cases}/{r.total_cases} · 均分 {r.avg_score} · {new Date(r.started_at).toLocaleTimeString()}
                  </div>
                  <div className="trace-item-input">{r.name ?? ''}</div>
                </button>
              ))}
              {!runs.length && <p className="empty-hint">还没有运行记录</p>}
            </Card>

            <div className="eval-result-main">
              {run && (
                <>
                  <div className="metric-grid">
                    <Card title="通过率"><div className="metric-value">{((m.passRate ?? 0) * 100).toFixed(1)}<small>%</small></div></Card>
                    <Card title="平均分"><div className="metric-value">{run.avg_score}</div></Card>
                    <Card title="正确性"><div className="metric-value">{m.avgCorrectness ?? 0}</div></Card>
                    <Card title="无幻觉分"><div className="metric-value">{m.avgHallucinationFree ?? 0}</div></Card>
                  </div>
                  <Card title="核心指标"
                    actions={<Button size="small" variant="outline" tag="a"
                      href={api.getEvalReportUrl(run.id)} target="_blank">查看 Markdown 报告</Button>}>
                    <div className="eval-metrics">
                      {Object.entries(m).map(([k, v]) => (
                        <div key={k} className="eval-metric"><span>{k}</span><strong>{v}</strong></div>
                      ))}
                    </div>
                  </Card>
                  <Card title={`逐用例结果（${results.length}）`}>
                    <table className="data-table eval-table">
                      <thead><tr>
                        <th>输入</th><th>正确性</th><th>相关性</th><th>无幻觉</th><th>语气</th><th>总分</th><th>通过</th><th>操作</th>
                      </tr></thead>
                      <tbody>
                        {results.map((r) => {
                          const s = scoresOf(r);
                          const isOpen = expanded === r.id;
                          // 详情行必须紧跟在当前行后面：若统一追加到 tbody 末尾，
                          // 结果多时详情会落在视口之外，看起来就像「点了没反应」
                          return (
                            <Fragment key={r.id}>
                              <tr className={isOpen ? 'eval-row-open' : undefined}>
                                <td>{r.input_text}</td>
                                <td>{s?.correctness?.toFixed(2) ?? '—'}</td>
                                <td>{s?.relevance?.toFixed(2) ?? '—'}</td>
                                <td>{s?.hallucination?.toFixed(2) ?? '—'}</td>
                                <td>{s?.tone?.toFixed(2) ?? '—'}</td>
                                <td><strong>{r.overall_score.toFixed(3)}</strong></td>
                                <td><Tag size="small" theme={r.passed ? 'success' : 'danger'}>{r.passed ? '通过' : '未通过'}</Tag></td>
                                <td><Button size="small" variant="text" onClick={() => setExpanded(isOpen ? null : r.id)}>
                                  {isOpen ? '收起' : '展开'}
                                </Button></td>
                              </tr>
                              {isOpen && (
                                <tr className="eval-detail-row" ref={detailRowRef}><td colSpan={8}>
                                  <div className="eval-detail">
                                    <div><strong>用户输入</strong><p>{r.input_text}</p></div>
                                    <div><strong>期望答案</strong><p>{r.expected_output ?? '—'}</p></div>
                                    <div><strong>实际输出</strong><p>{r.output_text ?? '—'}</p></div>
                                    <div><strong>Judge 评语</strong><p>{s?.reason ?? r.judge_reason ?? '—'}</p></div>
                                    <div className="eval-detail-meta">
                                      <span>耗时 {r.latency_ms} ms</span>
                                      <span>Token {r.token_prompt} / {r.token_completion}</span>
                                      <span>工具调用 {prettyList(r.tool_calls)}</span>
                                      <span>引用 {prettyList(r.citations)}</span>
                                    </div>
                                    {r.error && <div className="wf-error">错误：{r.error}</div>}
                                  </div>
                                </td></tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </Card>
                </>
              )}
              {!run && <Card><p className="empty-hint">选择左侧运行记录查看结果</p></Card>}
            </div>
          </div>
        </TabPanel>

        <TabPanel value="compare" label="A/B 对比">
          <Card title="两次运行对比" subtitle="用于验证 Prompt / Agent 版本调整是否带来真实提升">
            <div className="eval-control">
              <label>基线运行</label>
              <select className="rag-select" value={runA} onChange={(e) => setRunA(e.target.value)}>
                {runs.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.avg_score}</option>)}
              </select>
              <label>候选运行</label>
              <select className="rag-select" value={runB} onChange={(e) => setRunB(e.target.value)}>
                {runs.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.avg_score}</option>)}
              </select>
              <Button theme="primary" onClick={doCompare}>对比</Button>
            </div>
            {compare && (
              <>
                <table className="data-table" style={{ marginTop: 16 }}>
                  <thead><tr><th>指标</th><th>基线</th><th>候选</th><th>变化</th></tr></thead>
                  <tbody>
                    {Object.keys(compare.deltas).map((k) => {
                      const d = compare.deltas[k];
                      return (
                        <tr key={k}>
                          <td>{k}</td><td>{compare.metricsA[k] ?? 0}</td><td>{compare.metricsB[k] ?? 0}</td>
                          <td style={{ color: d > 0 ? '#00a870' : d < 0 ? '#d54941' : '#8f959e' }}>
                            {d > 0 ? '+' : ''}{d}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <h3 style={{ fontSize: 15, margin: '20px 0 10px' }}>逐用例分数变化</h3>
                <table className="data-table">
                  <thead><tr><th>输入</th><th>基线分</th><th>候选分</th><th>变化</th></tr></thead>
                  <tbody>
                    {compare.cases.map((c) => (
                      <tr key={c.caseId}>
                        <td>{c.inputText}</td><td>{c.scoreA.toFixed(3)}</td><td>{c.scoreB.toFixed(3)}</td>
                        <td style={{ color: c.delta > 0 ? '#00a870' : c.delta < 0 ? '#d54941' : '#8f959e' }}>
                          {c.delta > 0 ? '+' : ''}{c.delta}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </Card>
        </TabPanel>
      </Tabs>

      <Dialog visible={createVisible} header="新建评测集" onClose={() => setCreateVisible(false)}
        onConfirm={createDataset} confirmBtn="创建">
        <div className="test-dialog">
          <label>名称</label>
          <Input value={newName} onChange={(v) => setNewName(String(v))} placeholder="例如：售后客服黄金测试集 v2" />
          <p className="upload-hint">将自动填充 10 条基于示例知识库的种子用例</p>
        </div>
      </Dialog>

      <Dialog visible={caseVisible} header="添加测试用例" onClose={() => setCaseVisible(false)}
        onConfirm={addCase} confirmBtn="添加">
        <div className="test-dialog">
          <label>用户问题</label>
          <Input value={caseInput} onChange={(v) => setCaseInput(String(v))} placeholder="例如：退款多久到账？" />
          <label>期望答案（可选，用于 Judge 参考）</label>
          <Textarea value={caseExpected} onChange={(v) => setCaseExpected(String(v))} autosize={{ minRows: 3 }} />
        </div>
      </Dialog>
    </div>
  );
}
