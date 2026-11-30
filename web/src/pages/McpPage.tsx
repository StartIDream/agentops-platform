import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Dialog, Input, Select, Tag, message } from 'tdesign-react';
import { api } from '../api';

interface McpServer {
  id: string; name: string; url: string; status: string; tool_count: number;
}

export default function McpPage() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [visible, setVisible] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState('streamable_http');
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const navigate = useNavigate();

  function load() {
    api.listMcpServers().then(setServers).catch(() => {});
  }
  useEffect(() => { load(); }, []);

  async function add() {
    try {
      await api.addMcpServer({ name, url, transport });
      message.success('MCP 服务已添加');
      setVisible(false);
      setName(''); setUrl('');
      load();
    } catch (e) { message.error((e as Error).message); }
  }

  async function refresh(id: string) {
    setRefreshing(id);
    try {
      const res = await api.refreshMcpServer(id);
      message.success(res.isMock ? `连接失败，已降级加载 ${res.toolCount} 个模拟工具` : `已加载 ${res.toolCount} 个工具`);
      load();
    } catch (e) { message.error((e as Error).message); }
    finally { setRefreshing(null); }
  }

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>MCP 服务管理</h1>
          <p>通过 MCP 协议扩展 Agent 工具能力 · 连接失败自动降级为模拟工具</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button theme="primary" onClick={() => setVisible(true)}>+ 添加 MCP 服务</Button>
          <Button variant="outline" onClick={() => navigate('/tools')}>工具管理</Button>
        </div>
      </header>

      <div className="agent-grid">
        {servers.map((s) => (
          <Card key={s.id} title={s.name} subtitle={s.url}>
            <div className="agent-card-body">
              <div className="agent-tags">
                <Tag size="small" theme={s.status === 'connected' ? 'success' : s.status === 'error' ? 'warning' : 'default'}>{s.status}</Tag>
                <Tag size="small" variant="outline">{s.tool_count} 个工具</Tag>
              </div>
              <div className="tool-actions">
                <Button size="small" variant="outline" loading={refreshing === s.id} onClick={() => refresh(s.id)}>刷新工具清单</Button>
                <Button size="small" theme="danger" variant="text" onClick={() => api.deleteMcpServer(s.id).then(load)}>删除</Button>
              </div>
            </div>
          </Card>
        ))}
        {!servers.length && <Card><p className="empty-hint">暂无 MCP 服务，点击右上角添加一个（可填任意 URL 测试降级模拟）</p></Card>}
      </div>

      <Dialog visible={visible} header="添加 MCP 服务" onClose={() => setVisible(false)} footer={false} width={520}>
        <div className="test-dialog">
          <label>服务名称</label>
          <Input value={name} onChange={(v) => setName(String(v))} placeholder="例如：天气服务" />
          <label>服务 URL</label>
          <Input value={url} onChange={(v) => setUrl(String(v))} placeholder="http://localhost:9000/mcp" />
          <label>传输协议</label>
          <Select value={transport} onChange={(v) => setTransport(String(v))}
            options={[
              { label: 'streamable_http', value: 'streamable_http' },
              { label: 'sse', value: 'sse' },
              { label: 'stdio', value: 'stdio' },
            ]} />
          <Button theme="primary" onClick={add} disabled={!name || !url}>添加</Button>
        </div>
      </Dialog>
    </div>
  );
}
