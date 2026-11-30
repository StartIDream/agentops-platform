import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Tag } from 'tdesign-react';
import { api } from '../api';
import type { TraceMetrics } from '../types';

interface Trace {
  id: string;
  status: string;
  total_latency_ms: number;
  token_prompt: number;
  token_completion: number;
  created_at: string;
}

export default function DashboardPage() {
  const [traces, setTraces] = useState<Trace[]>([]);
  const [metrics, setMetrics] = useState<TraceMetrics | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    api.listTraces().then((res) => setTraces(res.list)).catch(() => {});
    // 指标卡走聚合接口，与链路追踪页保持同一口径
    api.getTraceMetrics(7).then(setMetrics).catch(() => {});
  }, []);

  const success = traces.filter((t) => t.status === 'success').length;
  const avgLatency = traces.length
    ? Math.round(traces.reduce((s, t) => s + t.total_latency_ms, 0) / traces.length) : 0;
  const totalTokens = traces.reduce((s, t) => s + t.token_prompt + t.token_completion, 0);

  const cards = metrics
    ? {
        requests: String(metrics.requestCount),
        successRate: `${(metrics.successRate * 100).toFixed(1)}%`,
        latency: String(metrics.latency.avg),
        tokens: (metrics.tokens.prompt + metrics.tokens.completion).toLocaleString(),
      }
    : {
        requests: String(traces.length),
        successRate: traces.length ? `${((success / traces.length) * 100).toFixed(1)}%` : '0',
        latency: String(avgLatency),
        tokens: totalTokens.toLocaleString(),
      };

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>数据看板</h1>
          <p>基于真实 Trace 的运行时指标</p>
        </div>
        <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
      </header>

      <div className="metric-grid">
        <Card title="总请求数"><div className="metric-value">{cards.requests}</div></Card>
        <Card title="成功率"><div className="metric-value">{cards.successRate}</div></Card>
        <Card title="平均延迟"><div className="metric-value">{cards.latency}<small>ms</small></div></Card>
        <Card title="总 Token"><div className="metric-value">{cards.tokens}</div></Card>
      </div>

      <Card title="最近 Trace" style={{ marginTop: 20 }}>
        <table className="data-table">
          <thead><tr><th>Trace ID</th><th>状态</th><th>延迟</th><th>Token</th><th>时间</th></tr></thead>
          <tbody>
            {traces.map((t) => (
              <tr key={t.id}>
                <td><code>{t.id}</code></td>
                <td><Tag size="small" theme={t.status === 'success' ? 'success' : 'warning'}>{t.status}</Tag></td>
                <td>{t.total_latency_ms}ms</td>
                <td>{t.token_prompt + t.token_completion}</td>
                <td>{new Date(t.created_at).toLocaleString()}</td>
              </tr>
            ))}
            {!traces.length && <tr><td colSpan={5} className="empty-hint">暂无数据，先去对话页面发几条消息</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
