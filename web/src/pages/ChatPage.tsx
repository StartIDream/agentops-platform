import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Input, Select, Tag, Tooltip } from 'tdesign-react';
import ReactMarkdown from 'react-markdown';
import { api, clearToken } from '../api';
import { useChatSSE } from '../hooks/useChatSSE';
import type { Agent, Conversation } from '../types';

export default function ChatPage() {
  const navigate = useNavigate();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [agentId, setAgentId] = useState('');
  const [currentConv, setCurrentConv] = useState<Conversation | null>(null);
  const [input, setInput] = useState('');
  const [showTrace, setShowTrace] = useState(true);
  const [expandedCitations, setExpandedCitations] = useState<Record<string, boolean>>({});
  const bottomRef = useRef<HTMLDivElement>(null);

  const { messages, steps, sending, traceId, send, stop, loadHistory, reset } = useChatSSE(currentConv?.id ?? '');

  useEffect(() => {
    api.listAgents().then((list) => {
      setAgents(list);
      if (list.length) setAgentId(list[0].id);
    }).catch(() => { clearToken(); navigate('/login'); });
    api.listConversations().then((res) => setConversations(res.list)).catch(() => {});
  }, [navigate]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function newConversation() {
    if (!agentId) return;
    const conv = await api.createConversation(agentId, '新会话');
    reset();
    setCurrentConv(conv);
    setConversations((prev) => [conv, ...prev]);
  }

  async function openConversation(conv: Conversation) {
    reset();
    setCurrentConv(conv);
    try {
      const res = await api.listMessages(conv.id);
      loadHistory(res.list);
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    } catch {
      loadHistory([]);
    }
  }

  function handleSend() {
    if (!currentConv || !input.trim()) return;
    const text = input;
    setInput('');
    send(text);
  }

  const agentName = useMemo(
    () => agents.find((a) => a.id === agentId)?.name ?? 'Agent',
    [agents, agentId],
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">A</span>
          <span>AgentOps</span>
        </div>
        <nav className="nav-links">
          <button className="nav-item active" onClick={() => navigate('/')}>对话</button>
          <button className="nav-item" onClick={() => navigate('/agents')}>Agent 管理</button>
          <button className="nav-item" onClick={() => navigate('/tools')}>工具系统</button>
          <button className="nav-item" onClick={() => navigate('/mcp')}>MCP 服务</button>
          <button className="nav-item" onClick={() => navigate('/review')}>人工确认</button>
          <button className="nav-item" onClick={() => navigate('/guardrail')}>安全护栏</button>
          <button className="nav-item" onClick={() => navigate('/knowledge')}>RAG 知识库</button>
          <button className="nav-item" onClick={() => navigate('/traces')}>链路追踪</button>
          <button className="nav-item" onClick={() => navigate('/eval')}>自动评测</button>
          <button className="nav-item" onClick={() => navigate('/prompt-lab')}>Prompt 实验室</button>
          <button className="nav-item" onClick={() => navigate('/dashboard')}>数据看板</button>
        </nav>
        <div className="sidebar-section">
          <div className="section-title">Agent</div>
          <Select value={agentId} onChange={(v) => setAgentId(String(v))} options={agents.map((a) => ({ label: a.name, value: a.id }))} />
        </div>
        <div className="sidebar-section grow">
          <div className="section-title">
            会话
            <Button size="small" variant="text" onClick={newConversation}>+ 新建</Button>
          </div>
          <div className="conv-list">
            {conversations.map((c) => (
              <div key={c.id} className={`conv-item ${currentConv?.id === c.id ? 'selected' : ''}`} onClick={() => openConversation(c)}>
                <span>{c.title ?? '新会话'}</span>
                <small>{c.message_count} 条</small>
              </div>
            ))}
            {!conversations.length && <p className="empty-hint">点击「新建」开始对话</p>}
          </div>
        </div>
        <Button variant="text" onClick={() => { clearToken(); navigate('/login'); }}>退出登录</Button>
      </aside>

      <main className="chat-main">
        <header className="chat-header">
          <div>
            <strong>{agentName}</strong>
            <Tag size="small" theme="success" style={{ marginLeft: 8 }}>ReAct 运行时</Tag>
          </div>
          <Button variant="outline" onClick={() => setShowTrace((v) => !v)}>
            {showTrace ? '隐藏执行过程' : '显示执行过程'}
          </Button>
        </header>

        <div className="chat-body">
          <div className="messages">
            {!currentConv && (
              <div className="welcome">
                <h2>AgentOps Platform</h2>
                <p>选择或新建一个会话，开始在 Agent 上测试对话。</p>
                <p className="welcome-tip">试试问：「我的订单 202411001 到哪了？」— 会触发真实工具调用链路</p>
              </div>
            )}
            {steps.some((s) => s.type === 'review_required') && (
              <div className="review-banner">
                <div>
                  <strong>需要人工确认</strong>
                  <p>检测到敏感操作已暂停执行。请在「人工确认」页面批准后，Agent 将自动继续。</p>
                </div>
                <Button theme="primary" size="small" onClick={() => navigate('/review')}>去审批</Button>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`message ${m.role}`}>
                <div className="message-role">{m.role === 'user' ? '你' : 'Agent'}</div>
                <div className="message-content">
                  {!!m.guardrailEvents?.length && (
                    <div className="guardrail-flags">
                      {m.guardrailEvents.map((g, i) => (
                        <div key={i} className={`guardrail-flag guardrail-${g.action}`}>
                          <Tag size="small" theme={g.action === 'blocked' ? 'danger' : g.action === 'escalated' ? 'warning' : 'primary'}>
                            护栏 · {g.stage === 'input' ? '输入' : '输出'}
                          </Tag>
                          <span>{g.message}</span>
                          <code>{g.ruleName}</code>
                        </div>
                      ))}
                    </div>
                  )}
                  {m.thinking && (
                    <details className="step-panel">
                      <summary>思考过程</summary>
                      <pre>{m.thinking}</pre>
                    </details>
                  )}
                  {!!m.toolCalls?.length && (
                    <details className="step-panel" open>
                      <summary>工具调用 ({m.toolCalls.length})</summary>
                      {m.toolCalls.map((tc) => {
                        const result = m.toolResults?.find((r) => r.executionId === tc.executionId);
                        return (
                          <div key={tc.executionId} className="tool-card">
                            <div className="tool-name">
                              <Tag size="small" theme={result?.status === 'success' ? 'success' : 'warning'}>{tc.toolName}</Tag>
                              <code>{JSON.stringify(tc.arguments)}</code>
                            </div>
                            {result && <pre className="tool-result">{JSON.stringify(result.result, null, 2)}</pre>}
                          </div>
                        );
                      })}
                    </details>
                  )}
                  {!!m.citations?.length && (
                    <details className="step-panel" open>
                      <summary>知识库引用 ({m.citations.length})</summary>
                      <div className="citation-list">
                        {m.citations.map((c, i) => {
                          const key = `${m.id}_${c.chunkId}`;
                          return (
                            <div key={key} className="citation-card">
                              <button className="citation-head" onClick={() =>
                                setExpandedCitations((prev) => ({ ...prev, [key]: !prev[key] }))
                              }>
                                <Tag size="small" theme="primary">[{i + 1}]</Tag>
                                <span>{c.docName}</span>
                                <span className="citation-score">相关度 {c.score.toFixed(3)}</span>
                              </button>
                              {expandedCitations[key] && <p className="citation-body">{c.snippet}</p>}
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  )}
                  {m.lowConfidence && <div className="low-confidence">⚠️ 知识库匹配度较低，建议联系人工客服核实</div>}
                  <div className="markdown-body"><ReactMarkdown>{m.content || (m.streaming ? '…' : '')}</ReactMarkdown></div>
                  {m.usage && (
                    <div className="message-meta">
                      <Tooltip content="本轮消耗 token"><span>tokens {m.usage.promptTokens}+{m.usage.completionTokens}</span></Tooltip>
                      <span>·</span>
                      <span>{m.latencyMs}ms</span>
                    </div>
                  )}
                </div>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>

          {showTrace && (
            <aside className="trace-panel">
              <h3>执行过程</h3>
              {traceId && <p className="trace-id">Trace: {traceId}</p>}
              {!steps.length && <p className="empty-hint">发送消息后，这里实时展示 ReAct 每一步事件。</p>}
              <div className="step-list">
                {steps.map((s, i) => (
                  <div key={i} className={`step-row step-${s.type}`}>
                    <span className="step-index">{i + 1}</span>
                    <div>
                      <strong>{s.type}</strong>
                      <div className="step-detail">
                        {'delta' in s.payload ? String(s.payload.delta).slice(0, 80)
                          : 'toolName' in s.payload ? String(s.payload.toolName)
                          : JSON.stringify(s.payload).slice(0, 100)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </aside>
          )}
        </div>

        <div className="composer">
          <Input
            placeholder={currentConv ? '输入消息，Enter 发送…' : '请先新建或选择会话'}
            value={input}
            disabled={!currentConv}
            onChange={(v) => setInput(String(v))}
            onEnter={handleSend}
          />
          {sending ? (
            <Button theme="danger" variant="outline" onClick={stop}>停止</Button>
          ) : (
            <Button theme="primary" onClick={handleSend} disabled={!currentConv || !input.trim()}>发送</Button>
          )}
        </div>
      </main>
    </div>
  );
}
