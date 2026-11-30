import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Select, Tag } from 'tdesign-react';
import { api } from '../api';
import type { ReplayStep, SpanNode, TraceDetail, TraceMetrics, TraceRecord } from '../types';

const KIND_LABEL: Record<string, string> = {
  agent: '编排', llm: '模型', tool: '工具', retrieval: '检索', memory: '记忆', guardrail: '护栏',
};

function flatten(nodes: SpanNode[], depth = 0): Array<{ node: SpanNode; depth: number }> {
  const out: Array<{ node: SpanNode; depth: number }> = [];
  for (const node of nodes) {
    out.push({ node, depth });
    out.push(...flatten(node.children, depth + 1));
  }
  return out;
}

function Waterfall({ spans, totalMs, selected, onSelect }: {
  spans: SpanNode[]; totalMs: number; selected: string | null; onSelect: (id: string) => void;
}) {
  const rows = flatten(spans);
  const scale = Math.max(totalMs, 1);
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="waterfall">
      <div className="wf-header">
        <span>Span / 调用链</span>
        <div className="wf-ticks">{ticks.map((t) => (
          <span key={t} style={{ left: `${t * 100}%` }}>{Math.round(t * scale)}ms</span>
        ))}</div>
        <span className="wf-time-head">耗时</span>
      </div>
      {rows.map(({ node, depth }) => (
        <div key={node.id}>
          <div
            className={`wf-row ${selected === node.id ? 'selected' : ''}`}
            onClick={() => onSelect(node.id)}
          >
            <div className="wf-label" style={{ paddingLeft: 8 + depth * 16 }}>
              <span className={`kind-dot kind-${node.kind}`} />
              <span className="wf-name">{node.name}</span>
              <Tag size="small" variant="outline">{KIND_LABEL[node.kind] ?? node.kind}</Tag>
              {node.status === 'error' && <Tag size="small" theme="danger">ERROR</Tag>}
            </div>
            <div className="wf-track">
              <div
                className={`wf-bar kind-${node.kind}`}
                style={{
                  left: `${Math.min(100, (node.startOffsetMs / scale) * 100)}%`,
                  width: `${Math.max(1.2, (node.durationMs / scale) * 100)}%`,
                }}
                title={`${node.name} · ${node.durationMs}ms`}
              />
            </div>
            <div className="wf-time">{node.durationMs}ms</div>
          </div>
          {selected === node.id && (
            <div className="wf-detail">
              <div><strong>输入</strong><pre>{JSON.stringify(node.input, null, 2)}</pre></div>
              <div><strong>输出</strong><pre>{JSON.stringify(node.output, null, 2)}</pre></div>
              {(node.tokenPrompt > 0 || node.tokenCompletion > 0) && (
                <div className="wf-tokens">Token：{node.tokenPrompt} + {node.tokenCompletion}</div>
              )}
              {node.error && <div className="wf-error">错误：{node.error}</div>}
            </div>
          )}
        </div>
      ))}
      {!rows.length && <p className="empty-hint">该 Trace 没有 Span 数据</p>}
    </div>
  );
}

export default function TracePage() {
  const navigate = useNavigate();
  const [traces, setTraces] = useState<TraceRecord[]>([]);
  const [detail, setDetail] = useState<TraceDetail | null>(null);
  const [replay, setReplay] = useState<ReplayStep[]>([]);
  const [metrics, setMetrics] = useState<TraceMetrics | null>(null);
  const [days, setDays] = useState(7);
  const [selectedId, setSelectedId] = useState('');
  const [selectedSpan, setSelectedSpan] = useState<string | null>(null);
  const [playIndex, setPlayIndex] = useState(-1);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    api.listTraces({ limit: 100 }).then((r) => {
      setTraces(r.list);
      if (!selectedId && r.list.length) setSelectedId(r.list[0].id);
    }).catch(() => {});
    api.getTraceMetrics(days).then(setMetrics).catch(() => {});
  }, [days]);

  useEffect(() => {
    if (!selectedId) return;
    api.getTrace(selectedId).then((d) => { setDetail(d); setSelectedSpan(null); }).catch(() => setDetail(null));
    api.getTraceReplay(selectedId).then(setReplay).catch(() => setReplay([]));
    setPlayIndex(-1);
    if (timerRef.current) window.clearInterval(timerRef.current);
  }, [selectedId]);

  const replayStep = playIndex >= 0 ? replay[playIndex] : null;
  const kindSummary = useMemo(() => detail ? Object.entries(detail.stats.byKind) : [], [detail]);

  function play() {
    if (timerRef.current) window.clearInterval(timerRef.current);
    setPlayIndex(0);
    timerRef.current = window.setInterval(() => {
      setPlayIndex((i) => {
        if (i >= replay.length - 1) {
          if (timerRef.current) window.clearInterval(timerRef.current);
          return i;
        }
        return i + 1;
      });
    }, 700);
  }

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>全链路追踪</h1>
          <p>Span 瀑布图 · 关键路径 · 逐步回放 · P95 延迟与成本归因</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Select value={days} onChange={(v) => setDays(Number(v))}
            options={[{ label: '近 7 天', value: 7 }, { label: '近 30 天', value: 30 }]} />
          <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
        </div>
      </header>

      <div className="metric-grid">
        <Card title="请求数"><div className="metric-value">{metrics?.requestCount ?? 0}</div></Card>
        <Card title="成功率"><div className="metric-value">{((metrics?.successRate ?? 0) * 100).toFixed(1)}<small>%</small></div></Card>
        <Card title="P95 延迟"><div className="metric-value">{metrics?.latency.p95 ?? 0}<small>ms</small></div></Card>
        <Card title="估算成本"><div className="metric-value">¥{(metrics?.costCny ?? 0).toFixed(4)}</div></Card>
        <Card title="工具成功率"><div className="metric-value">{((metrics?.tools.successRate ?? 0) * 100).toFixed(1)}<small>%</small></div></Card>
      </div>

      <div className="trace-layout">
        <Card title={`Trace 列表（${traces.length}）`} className="trace-list-card">
          {traces.map((t) => (
            <button key={t.id} className={`trace-item ${selectedId === t.id ? 'active' : ''}`}
              onClick={() => setSelectedId(t.id)}>
              <div className="trace-item-head">
                <code>{t.id}</code>
                <Tag size="small" theme={t.status === 'success' ? 'success' : 'warning'}>{t.status}</Tag>
              </div>
              <div className="trace-item-meta">
                {t.total_latency_ms}ms · {t.token_prompt + t.token_completion} tokens · {new Date(t.created_at).toLocaleTimeString()}
              </div>
              <div className="trace-item-input">{t.input_text?.slice(0, 40) ?? ''}</div>
            </button>
          ))}
          {!traces.length && <p className="empty-hint">暂无 Trace，先去对话页面发几条消息</p>}
        </Card>

        <div className="trace-detail">
          {detail && (
            <>
              <Card title={`调用链：${detail.trace.id}`}
                subtitle={`${detail.stats.spanCount} 个 Span · 关键路径 ${detail.stats.criticalPathMs}ms · 自耗时合计 ${detail.stats.selfTimeMs}ms`}>
                <div className="kind-summary">
                  {kindSummary.map(([kind, n]) => (
                    <Tag key={kind} size="small" variant="outline">{KIND_LABEL[kind] ?? kind} ×{n}</Tag>
                  ))}
                </div>
                <Waterfall spans={detail.spans} totalMs={Math.max(detail.stats.criticalPathMs, detail.trace.total_latency_ms)}
                  selected={selectedSpan} onSelect={setSelectedSpan} />
              </Card>

              <Card title="逐步回放" subtitle="按 Span 起始时间重放本次请求，便于定位瓶颈与异常"
                actions={<Button size="small" theme="primary" onClick={play} disabled={!replay.length}>播放</Button>}>
                <div className="replay-layout">
                  <div className="replay-list">
                    {replay.map((s, i) => (
                      <button key={s.step} className={`replay-row ${playIndex === i ? 'active' : ''}`}
                        onClick={() => setPlayIndex(i)}>
                        <span className="replay-step">{s.step}</span>
                        <Tag size="small" variant="outline">{s.type === 'span' ? (KIND_LABEL[s.kind ?? ''] ?? s.kind) : s.type}</Tag>
                        <span className="replay-name">{s.name ?? (s.type === 'input' ? '用户输入' : '最终回答')}</span>
                        <span className="replay-time">+{s.atMs}ms</span>
                      </button>
                    ))}
                  </div>
                  <div className="replay-payload">
                    {replayStep ? (
                      <>
                        <div className="replay-payload-title">
                          <strong>步骤 {replayStep.step} · {replayStep.name ?? replayStep.type}</strong>
                          {replayStep.durationMs !== undefined && <Tag size="small" theme="primary">{replayStep.durationMs}ms</Tag>}
                        </div>
                        <pre>{typeof replayStep.payload === 'string'
                          ? replayStep.payload : JSON.stringify(replayStep.payload, null, 2)}</pre>
                      </>
                    ) : <p className="empty-hint">点击「播放」或选择步骤查看详细输入输出</p>}
                  </div>
                </div>
              </Card>
            </>
          )}
          {!detail && <Card><p className="empty-hint">选择左侧 Trace 查看详情</p></Card>}
        </div>
      </div>
    </div>
  );
}
