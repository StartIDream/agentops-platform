import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Input, message } from 'tdesign-react';
import { api, setToken } from '../api';

export default function LoginPage() {
  const [username, setUsername] = useState('demo');
  const [password, setPassword] = useState('demo123');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  async function handleLogin() {
    setLoading(true);
    try {
      const res = await api.login(username, password);
      setToken(res.accessToken);
      message.success('登录成功');
      navigate('/');
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <Card className="login-card" title="AgentOps Platform" subtitle="企业级 Agent 应用开发平台">
        <div className="login-form">
          <label>用户名</label>
          <Input value={username} onChange={(v) => setUsername(String(v))} placeholder="demo" />
          <label>密码</label>
          <Input type="password" value={password} onChange={(v) => setPassword(String(v))} placeholder="demo123" />
          <Button theme="primary" block loading={loading} onClick={handleLogin}>登录</Button>
          <p className="login-hint">
            {import.meta.env.VITE_DEMO_MODE === '1'
              ? '在线演示版 · 任意账号密码均可登录，界面数据由前端内置，非真实后端'
              : '演示账号：demo / demo123'}
          </p>
        </div>
      </Card>
    </div>
  );
}
