import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Empty, Tag, message } from 'tdesign-react';
import { api } from '../api';
import type { ReviewRecord } from '../types';

export default function ReviewPage() {
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [processing, setProcessing] = useState<string | null>(null);
  const navigate = useNavigate();

  function load() {
    api.listReviews('pending').then(setReviews).catch(() => {});
  }
  useEffect(() => {
    load();
    const timer = setInterval(load, 3000); // 轮询待确认队列
    return () => clearInterval(timer);
  }, []);

  async function decide(id: string, action: 'approve' | 'reject') {
    setProcessing(id);
    try {
      if (action === 'approve') await api.approveReview(id);
      else await api.rejectReview(id);
      message.success(action === 'approve' ? '已批准，Agent 将继续执行' : '已拒绝');
      load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setProcessing(null);
    }
  }

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>人工确认队列</h1>
          <p>敏感工具调用在此审批 · 批准后 Agent 自动续跑 · 3 秒自动刷新</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="outline" onClick={() => navigate('/tools')}>工具管理</Button>
          <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
        </div>
      </header>

      {!reviews.length ? (
        <Card><Empty title="暂无待确认事项" description="触发退款类敏感操作后，会出现在这里" /></Card>
      ) : (
        <div className="review-list">
          {reviews.map((r) => {
            let payload: Record<string, unknown> = {};
            try { payload = JSON.parse(r.payload); } catch { /* ignore */ }
            return (
              <Card key={r.id} title={r.title ?? r.type}>
                <div className="review-body">
                  <div className="agent-tags">
                    <Tag size="small" theme={r.risk_level === 'high' ? 'danger' : 'warning'}>{r.risk_level} 风险</Tag>
                    <Tag size="small" variant="outline">{r.type}</Tag>
                    <span style={{ fontSize: 12, color: '#8f959e' }}>{new Date(r.created_at).toLocaleString()}</span>
                  </div>
                  <pre className="review-payload">{JSON.stringify(payload, null, 2)}</pre>
                  <div className="review-actions">
                    <Button theme="primary" loading={processing === r.id} onClick={() => decide(r.id, 'approve')}>批准执行</Button>
                    <Button theme="danger" variant="outline" disabled={processing === r.id} onClick={() => decide(r.id, 'reject')}>拒绝</Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
