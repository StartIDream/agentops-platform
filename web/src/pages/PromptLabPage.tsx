import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Button, Card, Dialog, Input, InputNumber, Select, Tag, Textarea, message, Tabs,
} from 'tdesign-react';
import { api } from '../api';
import type {
  ExperimentEvaluation, PromptExperiment, PromptTemplate, PromptVersion,
} from '../types';

const { TabPanel } = Tabs;

function statusTheme(status: string): 'success' | 'warning' | 'default' {
  if (status === 'prod' || status === 'promoted') return 'success';
  if (status === 'canary' || status === 'running' || status === 'draft') return 'warning';
  return 'default';
}

export default function PromptLabPage() {
  const navigate = useNavigate();

  // 模板 / 版本
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [selectedTpl, setSelectedTpl] = useState('');
  const [versions, setVersions] = useState<PromptVersion[]>([]);
  const [published, setPublished] = useState<PromptVersion | null>(null);
  const [diffText, setDiffText] = useState('');
  const [diffPair, setDiffPair] = useState<{ from: number; to: number } | null>(null);
  const [rendered, setRendered] = useState('');

  // 新建
  const [tplDialog, setTplDialog] = useState(false);
  const [newTpl, setNewTpl] = useState({ name: '', scene: 'rag', description: '' });
  const [verDialog, setVerDialog] = useState(false);
  const [newVer, setNewVer] = useState({ content: '', changeNote: '', variables: '' });

  // 实验
  const [experiments, setExperiments] = useState<PromptExperiment[]>([]);
  const [selectedExp, setSelectedExp] = useState<PromptExperiment | null>(null);
  const [evaluation, setEvaluation] = useState<ExperimentEvaluation | null>(null);
  const [expDialog, setExpDialog] = useState(false);
  const [newExp, setNewExp] = useState({ name: '', variantA: 0, variantB: 0, trafficSplit: 0.5, sampleMin: 30 });

  const tpl = templates.find((t) => t.name === selectedTpl) ?? null;

  function loadTemplates() {
    api.listPromptTemplates()
      .then((list) => {
        setTemplates(list);
        setSelectedTpl((cur) => cur || list[0]?.name || '');
      })
      .catch((e) => message.error(e.message || 'AI 服务未启动，无法加载 Prompt 模板'));
  }

  function loadVersions(name: string) {
    if (!name) return;
    api.listPromptVersions(name).then(setVersions).catch(() => setVersions([]));
    api.getPublishedPrompt(name).then(setPublished).catch(() => setPublished(null));
    setDiffText('');
    setRendered('');
  }

  function loadExperiments() {
    api.listExperiments()
      .then((list) => {
        setExperiments(list);
        setSelectedExp((cur) => list.find((e) => e.id === cur?.id) ?? list[0] ?? null);
      })
      .catch(() => setExperiments([]));
  }

  useEffect(() => { loadTemplates(); loadExperiments(); }, []);
  useEffect(() => { if (selectedTpl) loadVersions(selectedTpl); }, [selectedTpl]);
  useEffect(() => { setEvaluation(selectedExp?.result ?? null); }, [selectedExp]);

  const versionOptions = useMemo(
    () => versions.map((v) => ({ label: `v${v.version_no} · ${v.status}`, value: v.id })),
    [versions],
  );

  async function createTemplate() {
    if (!newTpl.name.trim()) return message.warning('请输入模板名称');
    try {
      const r = await api.createPromptTemplate(newTpl);
      message.success(`模板 ${r.name} 已创建`);
      setTplDialog(false);
      setSelectedTpl(r.name);
      loadTemplates();
    } catch (e) { message.error((e as Error).message); }
  }

  async function createVersion() {
    if (!newVer.content.trim()) return message.warning('请输入版本内容');
    try {
      await api.createPromptVersion(selectedTpl, {
        content: newVer.content,
        changeNote: newVer.changeNote,
        variables: newVer.variables.split(',').map((s) => s.trim()).filter(Boolean),
      });
      message.success('新版本已创建');
      setVerDialog(false);
      setNewVer({ content: '', changeNote: '', variables: '' });
      loadVersions(selectedTpl);
    } catch (e) { message.error((e as Error).message); }
  }

  async function doPublish(v: PromptVersion, status: string) {
    try {
      await api.publishPromptVersion(selectedTpl, v.id, status);
      message.success(`v${v.version_no} 已发布为 ${status}`);
      loadVersions(selectedTpl);
    } catch (e) { message.error((e as Error).message); }
  }

  async function doRollback(v: PromptVersion) {
    try {
      await api.rollbackPrompt(selectedTpl, v.id);
      message.success(`已回滚到 v${v.version_no}`);
      loadVersions(selectedTpl);
    } catch (e) { message.error((e as Error).message); }
  }

  async function doDiff() {
    if (!diffPair || !diffPair.from || !diffPair.to) return message.warning('请选择两个版本');
    if (diffPair.from === diffPair.to) return message.warning('请选择两个不同的版本');
    try {
      const r = await api.diffPrompt(selectedTpl, diffPair.from, diffPair.to);
      setDiffText(r.diff || '（无差异）');
    } catch (e) { message.error((e as Error).message); }
  }

  async function doRender() {
    try {
      const r = await api.renderPrompt(selectedTpl, published?.id ?? null, {});
      setRendered(r.rendered);
    } catch (e) { message.error((e as Error).message); }
  }

  async function createExperiment() {
    if (!newExp.variantA || !newExp.variantB) return message.warning('请选择 A / B 两个版本');
    if (!tpl) return message.warning('请先选择模板');
    try {
      const exp = await api.createExperiment({
        templateId: tpl.id,
        variantA: newExp.variantA,
        variantB: newExp.variantB,
        name: newExp.name,
        trafficSplit: newExp.trafficSplit,
        sampleMin: newExp.sampleMin,
        metric: 'judge_score',
      });
      message.success('实验已创建');
      setExpDialog(false);
      loadExperiments();
      setSelectedExp(exp);
    } catch (e) { message.error((e as Error).message); }
  }

  async function doEvaluate(autoPromote: boolean) {
    if (!selectedExp) return;
    try {
      const r = await api.evaluateExperiment(selectedExp.id, autoPromote);
      setEvaluation(r);
      message.success(r.significant ? '差异显著' : '样本不足或差异不显著');
      loadExperiments();
    } catch (e) { message.error((e as Error).message); }
  }

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>Prompt 实验室</h1>
          <p>Jinja2 模板 · sha256 版本链 · diff / 回滚 · A-B 显著性检验与自动晋升</p>
        </div>
        <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
      </header>

      <Tabs defaultValue="templates">
        <TabPanel label="模板与版本" value="templates">
          <Card
            title="模板列表"
            actions={<Button theme="primary" size="small" onClick={() => setTplDialog(true)}>新建模板</Button>}
            style={{ marginTop: 16 }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              {templates.map((t) => (
                <Tag
                  key={t.name}
                  theme={selectedTpl === t.name ? 'primary' : 'default'}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedTpl(t.name)}
                >
                  {t.name} <small style={{ opacity: 0.7 }}>· {t.scene}</small>
                </Tag>
              ))}
              {!templates.length && <span style={{ color: '#86909c' }}>暂无模板（请先启动 ai-service）</span>}
            </div>

            {tpl && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '8px 0' }}>
                  <strong>{tpl.name}</strong>
                  <span style={{ color: '#86909c', fontSize: 13 }}>{tpl.description || tpl.scene}</span>
                  <Button size="small" onClick={() => setVerDialog(true)}>新建版本</Button>
                  <Button size="small" variant="outline" onClick={doRender}>渲染已发布版本</Button>
                </div>

                <table className="data-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>版本</th><th>状态</th><th>hash</th><th>变更说明</th><th>作者</th><th>时间</th><th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {versions.map((v) => (
                      <tr key={v.id}>
                        <td>v{v.version_no}{published?.id === v.id ? ' ★' : ''}</td>
                        <td><Tag theme={statusTheme(v.status)}>{v.status}</Tag></td>
                        <td><code style={{ fontSize: 11 }}>{v.content_hash.slice(0, 10)}…</code></td>
                        <td>{v.change_note || '—'}</td>
                        <td>{v.author || '—'}</td>
                        <td>{new Date(v.created_at).toLocaleString('zh-CN')}</td>
                        <td>
                          <Button size="small" variant="text" onClick={() => doPublish(v, 'prod')}>发布</Button>
                          <Button size="small" variant="text" onClick={() => doPublish(v, 'canary')}>灰度</Button>
                          <Button size="small" variant="text" onClick={() => doRollback(v)}>回滚至此</Button>
                        </td>
                      </tr>
                    ))}
                    {!versions.length && <tr><td colSpan={7} style={{ color: '#86909c' }}>该模板暂无版本</td></tr>}
                  </tbody>
                </table>
              </>
            )}
          </Card>

          <Card title="版本 diff（双栏）" style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <span>从</span>
              <Select
                value={diffPair?.from || undefined}
                options={versionOptions}
                onChange={(v) => setDiffPair((p) => ({ from: Number(v), to: p?.to ?? 0 }))}
                style={{ width: 200 }}
                placeholder="选择版本"
              />
              <span>到</span>
              <Select
                value={diffPair?.to || undefined}
                options={versionOptions}
                onChange={(v) => setDiffPair((p) => ({ from: p?.from ?? 0, to: Number(v) }))}
                style={{ width: 200 }}
                placeholder="选择版本"
              />
              <Button theme="primary" size="small" onClick={doDiff}>对比</Button>
              <Button size="small" variant="outline" onClick={() => {
                const ids = versions.slice(0, 2).map((v) => v.id);
                if (ids.length === 2) { setDiffPair({ from: ids[1], to: ids[0] }); }
              }}>选最近两版</Button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
              <div>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>版本 A（from）</div>
                <pre className="diff-pane">{versions.find((v) => v.id === diffPair?.from)?.content || '—'}</pre>
              </div>
              <div>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>版本 B（to）</div>
                <pre className="diff-pane">{versions.find((v) => v.id === diffPair?.to)?.content || '—'}</pre>
              </div>
            </div>
            {diffText && (
              <div style={{ marginTop: 12 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>unified diff</div>
                <pre className="diff-pane diff-result">{diffText}</pre>
              </div>
            )}
            {rendered && (
              <div style={{ marginTop: 12 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>渲染结果（已发布版本）</div>
                <pre className="diff-pane">{rendered}</pre>
              </div>
            )}
          </Card>
        </TabPanel>

        <TabPanel label="A-B 实验" value="experiments">
          <Card
            title="实验列表"
            actions={<Button theme="primary" size="small" onClick={() => {
              if (!tpl) return message.warning('请先在「模板与版本」选择一个模板');
              setNewExp((e) => ({ ...e, variantA: versions[1]?.id ?? 0, variantB: versions[0]?.id ?? 0 }));
              setExpDialog(true);
            }}>新建实验</Button>}
            style={{ marginTop: 16 }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              {experiments.map((e) => (
                <Tag
                  key={e.id}
                  theme={selectedExp?.id === e.id ? 'primary' : 'default'}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedExp(e)}
                >
                  #{e.id} {e.name || `模板${e.template_id}`} · {e.status}
                </Tag>
              ))}
              {!experiments.length && <span style={{ color: '#86909c' }}>暂无实验</span>}
            </div>

            {selectedExp && (
              <div className="metric-grid" style={{ marginBottom: 12 }}>
                <Card title="样本 A / B"><div className="metric-value">{evaluation?.n_a ?? '—'} / {evaluation?.n_b ?? '—'}</div></Card>
                <Card title="均值 A / B"><div className="metric-value">{(evaluation?.mean_a ?? 0).toFixed(3)} / {(evaluation?.mean_b ?? 0).toFixed(3)}</div></Card>
                <Card title="Lift"><div className="metric-value">{evaluation ? `${(evaluation.lift * 100).toFixed(1)}%` : '—'}</div></Card>
                <Card title="p-value"><div className="metric-value">{evaluation ? evaluation.p_value.toFixed(4) : '—'}</div></Card>
              </div>
            )}

            {selectedExp && (
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <Tag theme={statusTheme(selectedExp.status)}>{selectedExp.status}</Tag>
                <span style={{ fontSize: 13, color: '#4e5969' }}>
                  流量 B {Math.round(selectedExp.traffic_split * 100)}% · 最小样本 {selectedExp.sample_min} · 指标 {selectedExp.metric}
                </span>
                <Button size="small" onClick={() => doEvaluate(false)}>计算显著性</Button>
                <Button size="small" theme="primary" onClick={() => doEvaluate(true)}>检验并自动晋升</Button>
                {evaluation && (
                  <Tag theme={evaluation.significant ? 'success' : 'warning'}>
                    {evaluation.significant
                      ? `显著${evaluation.auto_promoted ? ' · 已晋升' : ''}`
                      : '不显著 / 样本不足'}
                  </Tag>
                )}
              </div>
            )}
            {evaluation && (
              <pre className="diff-pane" style={{ marginTop: 12 }}>
                {JSON.stringify(evaluation, null, 2)}
              </pre>
            )}
          </Card>
        </TabPanel>
      </Tabs>

      <Dialog header="新建 Prompt 模板" visible={tplDialog} onClose={() => setTplDialog(false)}
        onConfirm={createTemplate} onCancel={() => setTplDialog(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div><label>名称</label><Input value={newTpl.name} onChange={(v) => setNewTpl({ ...newTpl, name: String(v) })} placeholder="rag_answer" /></div>
          <div><label>场景</label><Input value={newTpl.scene} onChange={(v) => setNewTpl({ ...newTpl, scene: String(v) })} /></div>
          <div><label>描述</label><Input value={newTpl.description} onChange={(v) => setNewTpl({ ...newTpl, description: String(v) })} /></div>
        </div>
      </Dialog>

      <Dialog header={`为 ${selectedTpl} 新建版本`} visible={verDialog} onClose={() => setVerDialog(false)}
        onConfirm={createVersion} onCancel={() => setVerDialog(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div><label>内容（支持 Jinja2 变量 {'{{ var }}'}）</label>
            <Textarea value={newVer.content} onChange={(v) => setNewVer({ ...newVer, content: String(v) })} autosize={{ minRows: 5 }} /></div>
          <div><label>变更说明</label><Input value={newVer.changeNote} onChange={(v) => setNewVer({ ...newVer, changeNote: String(v) })} /></div>
          <div><label>变量声明（逗号分隔）</label><Input value={newVer.variables} onChange={(v) => setNewVer({ ...newVer, variables: String(v) })} placeholder="question, context" /></div>
        </div>
      </Dialog>

      <Dialog header="新建 A-B 实验" visible={expDialog} onClose={() => setExpDialog(false)}
        onConfirm={createExperiment} onCancel={() => setExpDialog(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div><label>实验名称</label><Input value={newExp.name} onChange={(v) => setNewExp({ ...newExp, name: String(v) })} /></div>
          <div><label>版本 A（对照）</label>
            <Select value={newExp.variantA || undefined} options={versionOptions}
              onChange={(v) => setNewExp({ ...newExp, variantA: Number(v) })} /></div>
          <div><label>版本 B（候选）</label>
            <Select value={newExp.variantB || undefined} options={versionOptions}
              onChange={(v) => setNewExp({ ...newExp, variantB: Number(v) })} /></div>
          <div><label>B 流量占比</label>
            <InputNumber value={newExp.trafficSplit} min={0} max={1} step={0.1}
              onChange={(v) => setNewExp({ ...newExp, trafficSplit: Number(v) })} /></div>
          <div><label>最小样本量</label>
            <InputNumber value={newExp.sampleMin} min={2}
              onChange={(v) => setNewExp({ ...newExp, sampleMin: Number(v) })} /></div>
        </div>
      </Dialog>
    </div>
  );
}
