import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Tag } from 'tdesign-react';
import { api } from '../api';
import type { Agent } from '../types';

export default function AgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const navigate = useNavigate();

  useEffect(() => {
    api.listAgents().then(setAgents).catch(() => {});
  }, []);

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>Agent 管理</h1>
          <p>查看当前租户下的 Agent 配置与版本</p>
        </div>
        <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
      </header>
      <div className="agent-grid">
        {agents.map((agent) => (
          <Card key={agent.id} title={agent.name} subtitle={agent.description ?? '暂无描述'}>
            <div className="agent-card-body">
              <div className="agent-tags">
                <Tag size="small" theme={agent.status === 'published' ? 'success' : 'default'}>{agent.status}</Tag>
                <Tag size="small" variant="outline">{agent.mode}</Tag>
                <Tag size="small" variant="outline">{agent.model_name}</Tag>
              </div>
              <p className="agent-prompt">{agent.system_prompt.slice(0, 120)}…</p>
              <Button size="small" variant="outline" onClick={() => navigate('/')}>去对话</Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
