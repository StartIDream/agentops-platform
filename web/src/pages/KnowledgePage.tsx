import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Button, Card, Dialog, Input, InputNumber, Tag, Textarea, message, Switch, Tabs,
} from 'tdesign-react';
import { api } from '../api';
import type { ChunkRecord, KnowledgeBase, KnowledgeDocument, RagConfig, RetrieveResult } from '../types';

const { TabPanel } = Tabs;

export default function KnowledgePage() {
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [chunks, setChunks] = useState<ChunkRecord[]>([]);
  const [retrieve, setRetrieve] = useState<RetrieveResult | null>(null);
  const [query, setQuery] = useState('退款多久到账？');
  const [searching, setSearching] = useState(false);
  const [createVisible, setCreateVisible] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [uploading, setUploading] = useState(false);
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [agentId, setAgentId] = useState('ag_support_demo');
  const [ragConfig, setRagConfig] = useState<RagConfig>({});

  const kb = kbs.find((k) => k.id === selected);

  function loadKbs() {
    api.listKnowledgeBases().then((list) => {
      setKbs(list);
      if (!selected && list.length) setSelected(list[0].id);
    }).catch((e) => message.error(e.message));
  }

  function loadKbData(id: string) {
    api.listDocuments(id).then(setDocs).catch(() => {});
    api.listChunks(id).then(setChunks).catch(() => {});
    setRetrieve(null);
  }

  useEffect(() => { loadKbs(); api.listAgents().then((list) => setAgents(list.map((a) => ({ id: a.id, name: a.name })))).catch(() => {}); }, []);
  useEffect(() => { if (selected) loadKbData(selected); }, [selected]);
  useEffect(() => {
    if (agentId) api.getRagConfig(agentId).then((r) => setRagConfig(r.ragConfig ?? {})).catch(() => {});
  }, [agentId]);

  async function createKb() {
    if (!newName.trim()) return message.warning('请输入知识库名称');
    try {
      const created = await api.createKnowledgeBase({
        name: newName.trim(), description: newDesc || undefined,
        chunkSize: 500, chunkOverlap: 50, topK: 5,
        similarityThreshold: 0.45, rerankEnabled: true,
      });
      message.success('知识库已创建');
      setCreateVisible(false);
      setNewName(''); setNewDesc('');
      await loadKbs();
      setSelected(created.id);
    } catch (e) { message.error((e as Error).message); }
  }

  async function onUpload(file: File | undefined) {
    if (!file || !selected) return;
    setUploading(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(file);
      });
      await api.uploadDocument(selected, file.name, base64, file.type);
      message.success('文档已上传并完成索引');
      loadKbData(selected);
      loadKbs();
    } catch (e) { message.error((e as Error).message); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  }

  async function doSearch() {
    if (!selected || !query.trim()) return;
    setSearching(true);
    try {
      setRetrieve(await api.searchKb(selected, query.trim(), { topK: 5 }));
    } catch (e) { message.error((e as Error).message); }
    finally { setSearching(false); }
  }

  async function patchKb(patch: unknown) {
    if (!kb) return;
    try { await api.updateKnowledgeBase(kb.id, patch); loadKbs(); }
    catch (e) { message.error((e as Error).message); }
  }

  async function updateAgentConfig(patch: Partial<RagConfig>) {
    const next = { ...ragConfig, ...patch };
    setRagConfig(next);
    try { await api.updateRagConfig(agentId, { ragConfig: patch }); message.success('Agent RAG 配置已更新'); }
    catch (e) { message.error((e as Error).message); }
  }

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>RAG 知识库</h1>
          <p>文档解析 · 分块索引 · BM25 + 向量混合检索 · RRF 融合 · Rerank 重排 · 引用溯源</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button theme="primary" onClick={() => setCreateVisible(true)}>新建知识库</Button>
          <Button variant="outline" onClick={() => navigate('/')}>返回对话</Button>
        </div>
      </header>

      <div className="kb-layout">
        <Card title="知识库列表" className="kb-list-card">
          {kbs.map((k) => (
            <button
              key={k.id}
              className={`kb-item ${selected === k.id ? 'active' : ''}`}
              onClick={() => setSelected(k.id)}
            >
              <div className="kb-item-title">{k.name}</div>
              <div className="kb-item-meta">
                {k.doc_count} 文档 · {k.chunk_count} 分块 · topK={k.top_k}
              </div>
            </button>
          ))}
          {!kbs.length && <p className="empty-hint">还没有知识库，点击右上角新建</p>}
        </Card>

        <div className="kb-main">
          {/* Agent 绑定配置 */}
          <Card title="Agent RAG 绑定" subtitle="启用后对话会先检索知识库，并把引用流式返回给前端">
            <div className="rag-bind">
              <label>Agent</label>
              <select value={agentId} onChange={(e) => setAgentId(e.target.value)} className="rag-select">
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                {!agents.length && <option value="ag_support_demo">智能客服助手</option>}
              </select>
              <label>启用 RAG</label>
              <Switch value={!!ragConfig.enabled} onChange={(v) => updateAgentConfig({ enabled: !!v })} />
              <label>绑定知识库</label>
              <select
                className="rag-select"
                value={ragConfig.knowledgeBaseIds?.[0] ?? ''}
                onChange={(e) => updateAgentConfig({ knowledgeBaseIds: e.target.value ? [e.target.value] : [], enabled: !!e.target.value })}
              >
                <option value="">未绑定</option>
                {kbs.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
              </select>
              <label>Top K</label>
              <InputNumber
                value={ragConfig.topK ?? 5} min={1} max={20}
                onChange={(v) => updateAgentConfig({ topK: Number(v) || 5 })}
              />
              <label>置信度阈值</label>
              <InputNumber
                value={ragConfig.threshold ?? 0.45} min={0} max={1} step={0.05}
                onChange={(v) => updateAgentConfig({ threshold: Number(v) || 0.45 })}
              />
            </div>
          </Card>

          {kb && (
            <>
              <Card title={`知识库配置：${kb.name}`} subtitle="修改后对新索引生效">
                <div className="rag-bind">
                  <label>分块大小</label>
                  <InputNumber value={kb.chunk_size} min={80} max={4000}
                    onChange={(v) => patchKb({ chunkSize: Number(v) })} />
                  <label>重叠字符</label>
                  <InputNumber value={kb.chunk_overlap} min={0} max={1000}
                    onChange={(v) => patchKb({ chunkOverlap: Number(v) })} />
                  <label>召回 Top K</label>
                  <InputNumber value={kb.top_k} min={1} max={20}
                    onChange={(v) => patchKb({ topK: Number(v) })} />
                  <label>相似度阈值</label>
                  <InputNumber value={kb.similarity_threshold} min={0} max={1} step={0.05}
                    onChange={(v) => patchKb({ similarityThreshold: Number(v) })} />
                  <label>Rerank 重排</label>
                  <Switch value={!!kb.rerank_enabled} onChange={(v) => patchKb({ rerankEnabled: !!v })} />
                  <Tag theme="primary" variant="outline">嵌入：{retrieve?.embeddingMode === 'mock' ? '本地哈希（演示）' : 'API'}</Tag>
                </div>
              </Card>

              <Card title={`文档（${docs.length}）`}
                subtitle="支持 TXT / Markdown / HTML / PDF / DOCX，上传后自动解析、分块、嵌入、建索引">
                <div className="kb-upload">
                  <input ref={fileRef} type="file" hidden
                    accept=".txt,.md,.markdown,.html,.htm,.csv,.json,.pdf,.docx"
                    onChange={(e) => onUpload(e.target.files?.[0])} />
                  <Button theme="primary" loading={uploading} onClick={() => fileRef.current?.click()}>
                    上传文档
                  </Button>
                  <span className="upload-hint">或直接用示例文件 docs/sample-kb.md 演示</span>
                </div>
                <div className="doc-list">
                  {docs.map((d) => (
                    <div key={d.id} className="doc-row">
                      <div>
                        <strong>{d.name}</strong>
                        <div className="kb-item-meta">
                          {(d.file_size / 1024).toFixed(1)} KB · {d.chunk_count} 分块 · v{d.version}
                          {d.error && <span style={{ color: '#d54941' }}> · {d.error}</span>}
                        </div>
                      </div>
                      <div className="doc-actions">
                        <Tag size="small" theme={
                          d.status === 'ready' ? 'success' : d.status === 'failed' ? 'danger' : 'warning'
                        }>{d.status}</Tag>
                        <Button size="small" variant="text" onClick={async () => {
                          await api.reindexDocument(d.id); message.success('已重建索引');
                          loadKbData(kb.id); loadKbs();
                        }}>重建索引</Button>
                        <Button size="small" variant="text" theme="danger" onClick={async () => {
                          await api.deleteDocument(d.id); message.success('文档已删除');
                          loadKbData(kb.id); loadKbs();
                        }}>删除</Button>
                      </div>
                    </div>
                  ))}
                  {!docs.length && <p className="empty-hint">暂无文档，上传一份 Markdown 试试</p>}
                </div>
              </Card>

              <Card>
                <Tabs defaultValue="search">
                  <TabPanel value="search" label="检索调试">
                    <div className="search-bar">
                      <Input value={query} onChange={(v) => setQuery(String(v))}
                        placeholder="输入问题，观察双路召回与重排得分" />
                      <Button theme="primary" loading={searching} onClick={doSearch}>混合检索</Button>
                    </div>
                    {retrieve && (
                      <>
                        <div className="rag-stats">
                          <Tag>BM25 召回 {retrieve.stages.bm25}</Tag>
                          <Tag>向量召回 {retrieve.stages.vector}</Tag>
                          <Tag>RRF 融合 {retrieve.stages.fused}</Tag>
                          <Tag>Rerank {retrieve.stages.reranked}</Tag>
                          <Tag>耗时 {retrieve.elapsedMs}ms</Tag>
                          <Tag theme={retrieve.lowConfidence ? 'warning' : 'success'}>
                            {retrieve.lowConfidence
                              ? `低置信度 → 转人工（向量下限 ${retrieve.vectorFloor}）`
                              : `置信度达标 (≥${retrieve.threshold})`}
                          </Tag>
                        </div>
                        <div className="result-list">
                          {retrieve.chunks.map((c, i) => (
                            <div key={c.chunkId} className="result-row">
                              <div className="result-head">
                                <strong>#{i + 1} {c.documentName}</strong>
                                {c.heading && <Tag size="small" variant="outline">{c.heading}</Tag>}
                                <span className="result-score">最终 {c.score.toFixed(3)}</span>
                              </div>
                              <div className="score-bars">
                                <span>BM25 <b>{c.bm25Score.toFixed(2)}</b></span>
                                <span>向量 <b>{c.vectorScore.toFixed(3)}</b></span>
                                <span>RRF <b>{c.rrfScore.toFixed(4)}</b></span>
                                <span>Rerank <b>{c.rerankScore?.toFixed(3) ?? '-'}</b></span>
                              </div>
                              <p className="result-snippet">{c.snippet}</p>
                            </div>
                          ))}
                          {!retrieve.chunks.length && <p className="empty-hint">没有命中任何片段，试试换一种问法</p>}
                        </div>
                      </>
                    )}
                  </TabPanel>
                  <TabPanel value="chunks" label={`分块预览（${chunks.length}）`}>
                    <div className="chunk-list">
                      {chunks.map((c) => (
                        <div key={c.id} className="chunk-row">
                          <div className="result-head">
                            <Tag size="small" theme="primary">#{c.chunk_index}</Tag>
                            <span className="kb-item-meta">{c.token_count} tokens · {c.embedding_model}</span>
                          </div>
                          <p className="result-snippet">{c.content}</p>
                        </div>
                      ))}
                      {!chunks.length && <p className="empty-hint">上传文档后这里会显示分块结果</p>}
                    </div>
                  </TabPanel>
                </Tabs>
              </Card>
            </>
          )}
        </div>
      </div>

      <Dialog visible={createVisible} header="新建知识库" onClose={() => setCreateVisible(false)}
        onConfirm={createKb} confirmBtn="创建">
        <div className="test-dialog">
          <label>名称</label>
          <Input value={newName} onChange={(v) => setNewName(String(v))} placeholder="例如：售后政策库" />
          <label>描述</label>
          <Textarea value={newDesc} onChange={(v) => setNewDesc(String(v))} placeholder="可选" />
        </div>
      </Dialog>
    </div>
  );
}
