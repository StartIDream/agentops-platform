import { config } from '../../config/index.js';
import { db } from '../../db/client.js';
import { bm25Index } from './BM25Index.js';
import { embeddingClient, tokenize } from './EmbeddingClient.js';
import { vectorIndex } from './VectorIndex.js';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentName: string;
  heading: string;
  content: string;
  snippet: string;
  score: number;
  bm25Score: number;
  vectorScore: number;
  rrfScore: number;
  rerankScore: number | null;
}

export interface RetrieveResult {
  query: string;
  chunks: RetrievedChunk[];
  lowConfidence: boolean;
  threshold: number;
  vectorFloor: number;
  embeddingMode: 'api' | 'mock';
  elapsedMs: number;
  stages: { bm25: number; vector: number; fused: number; reranked: number };
}

interface ChunkRow {
  id: string;
  document_id: string;
  knowledge_base_id: string;
  content: string;
  metadata: string;
}

/** 混合检索：BM25 + 向量双路召回 → RRF 融合 → Rerank → 置信度阈值 */
export class RetrieveService {
  async retrieve(
    query: string,
    knowledgeBaseId: string,
    options: { topK?: number; threshold?: number; rerank?: boolean } = {},
  ): Promise<RetrieveResult> {
    const started = Date.now();
    const kb = db.prepare('SELECT * FROM knowledge_bases WHERE id = ?').get(knowledgeBaseId) as
      | { top_k: number; similarity_threshold: number; rerank_enabled: number }
      | undefined;
    if (!kb) throw new Error(`知识库不存在: ${knowledgeBaseId}`);

    const topK = options.topK ?? kb.top_k ?? config.ragTopK;
    const threshold = options.threshold ?? kb.similarity_threshold ?? config.ragSimilarityThreshold;
    const useRerank = options.rerank ?? Boolean(kb.rerank_enabled);

    // 1. 双路召回（各取 topK*3 候选）
    const candidateK = Math.max(20, topK * 3);
    const bm25Hits = bm25Index.search(query, knowledgeBaseId, candidateK);
    const queryEmbedding = await embeddingClient.embedOne(query);
    const vectorHits = vectorIndex.search(queryEmbedding, knowledgeBaseId, candidateK);

    // 2. RRF 倒数排名融合
    const fused = this.reciprocalRankFusion(bm25Hits, vectorHits);

    // 3. 读取 chunk 正文
    const allIds = [...fused.keys()];
    const rows = allIds.length
      ? db.prepare(`SELECT id, document_id, knowledge_base_id, content, metadata FROM chunks WHERE id IN (${allIds.map(() => '?').join(',')})`)
        .all(...allIds) as ChunkRow[]
      : [];
    const rowMap = new Map(rows.map((r) => [r.id, r]));
    const docNames = new Map<string, string>();
    for (const r of rows) {
      if (!docNames.has(r.document_id)) {
        const doc = db.prepare('SELECT name FROM documents WHERE id = ?').get(r.document_id) as
          | { name: string } | undefined;
        docNames.set(r.document_id, doc?.name ?? r.document_id);
      }
    }

    const bm25Map = new Map(bm25Hits.map((h, i) => [h.chunkId, { score: h.score, rank: i + 1 }]));
    const vectorMap = new Map(vectorHits.map((h, i) => [h.chunkId, { score: h.score, rank: i + 1 }]));

    let chunks: RetrievedChunk[] = allIds.map<RetrievedChunk | null>((id) => {
      const row = rowMap.get(id);
      if (!row) return null;
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(row.metadata || '{}'); } catch { /* ignore */ }
      const rrf = fused.get(id)!;
      return {
        chunkId: id,
        documentId: row.document_id,
        documentName: docNames.get(row.document_id) ?? String(meta.documentName ?? ''),
        heading: String(meta.heading ?? ''),
        content: row.content,
        snippet: this.makeSnippet(row.content, query),
        score: rrf.normalized,
        bm25Score: bm25Map.get(id)?.score ?? 0,
        vectorScore: vectorMap.get(id)?.score ?? 0,
        rrfScore: rrf.raw,
        rerankScore: null,
      };
    }).filter((c): c is RetrievedChunk => c !== null);

    const afterFusion = chunks.length;

    // 4. Rerank：有 API Key 用 LLM 打分，否则用启发式（查询词覆盖 + 位置 + 密度）
    if (useRerank && chunks.length > 1) {
      const candidates = chunks.slice(0, Math.max(topK * 2, 10));
      const scores = await this.rerank(query, candidates, kb.top_k);
      chunks = candidates.map((c) => {
        const rerankScore = scores.get(c.chunkId) ?? 0;
        return {
          ...c,
          rerankScore,
          score: 0.7 * rerankScore + 0.3 * c.score,
        };
      }).sort((a, b) => b.score - a.score);
    }

    const top = chunks.slice(0, topK);
    // 双判据：融合分低于阈值，或向量路完全没有语义信号（防止高频词造成的 BM25 虚高）→ 转人工
    const lowConfidence = top.length === 0
      || top[0].score < threshold
      || top[0].vectorScore < config.ragMinVectorScore;

    return {
      query,
      chunks: top,
      lowConfidence,
      threshold,
      vectorFloor: config.ragMinVectorScore,
      embeddingMode: embeddingClient.mode,
      elapsedMs: Date.now() - started,
      stages: {
        bm25: bm25Hits.length,
        vector: vectorHits.length,
        fused: afterFusion,
        reranked: useRerank ? chunks.length : 0,
      },
    };
  }

  /** RRF: score(d) = Σ 1/(k + rank(d))，k=60；再按理论最大值归一化到 0~1 */
  private reciprocalRankFusion(
    bm25: Array<{ chunkId: string; score: number }>,
    vector: Array<{ chunkId: string; score: number }>,
    k = 60,
  ): Map<string, { raw: number; normalized: number }> {
    const scores = new Map<string, number>();
    bm25.forEach((hit, i) => scores.set(hit.chunkId, (scores.get(hit.chunkId) ?? 0) + 1 / (k + i + 1)));
    vector.forEach((hit, i) => scores.set(hit.chunkId, (scores.get(hit.chunkId) ?? 0) + 1 / (k + i + 1)));
    const max = 2 / (k + 1); // 两路都第一
    const out = new Map<string, { raw: number; normalized: number }>();
    for (const [id, raw] of scores) out.set(id, { raw, normalized: raw / max });
    return out;
  }

  /** 启发式重排：查询词覆盖率 60% + 首次命中位置 20% + 命中密度 20% */
  private heuristicRerank(query: string, chunks: RetrievedChunk[]): Map<string, number> {
    const qTokens = [...new Set(tokenize(query))];
    const out = new Map<string, number>();
    for (const chunk of chunks) {
      const tokens = tokenize(chunk.content);
      const set = new Set(tokens);
      const matched = qTokens.filter((t) => set.has(t));
      const coverage = qTokens.length ? matched.length / qTokens.length : 0;
      const firstHit = matched.length
        ? Math.min(...matched.map((t) => tokens.indexOf(t)))
        : tokens.length;
      const position = firstHit === tokens.length ? 0 : Math.max(0, 1 - firstHit / Math.max(tokens.length, 1));
      const density = tokens.length ? Math.min(1, matched.length / (tokens.length / 40)) : 0;
      out.set(chunk.chunkId, Math.min(1, 0.6 * coverage + 0.2 * position + 0.2 * density));
    }
    return out;
  }

  /** LLM Rerank：让模型输出 chunkId 及相关度 0~1，失败降级启发式 */
  private async rerank(query: string, chunks: RetrievedChunk[], topK: number): Promise<Map<string, number>> {
    if (config.useMockLLM) return this.heuristicRerank(query, chunks);
    try {
      const items = chunks.map((c, i) => `[${i}] ${c.chunkId}: ${c.content.slice(0, 300)}`).join('\n');
      const res = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.openaiApiKey}` },
        body: JSON.stringify({
          model: config.defaultModel,
          temperature: 0,
          messages: [
            { role: 'system', content: '你是相关性打分器。对每个片段输出 JSON 数组 [{"id":"chunkId","score":0到1}]，只输出 JSON。' },
            { role: 'user', content: `问题：${query}\n\n片段：\n${items}` },
          ],
        }),
      });
      if (!res.ok) throw new Error(`rerank API ${res.status}`);
      const body = (await res.json()) as { choices: Array<{ message: { content: string } }> };
      const text = body.choices[0]?.message.content ?? '';
      const jsonText = text.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
      const parsed = JSON.parse(jsonText) as Array<{ id: string; score: number }>;
      const out = new Map<string, number>();
      for (const item of parsed) if (typeof item.score === 'number') out.set(item.id, Math.max(0, Math.min(1, item.score)));
      return out.size ? out : this.heuristicRerank(query, chunks.slice(0, topK));
    } catch (err) {
      console.warn('[rerank] LLM 打分失败，降级启发式:', err instanceof Error ? err.message : err);
      return this.heuristicRerank(query, chunks);
    }
  }

  private makeSnippet(content: string, query: string, maxLen = 160): string {
    const terms = tokenize(query).filter((t) => t.length >= 2);
    let pos = -1;
    for (const t of terms) {
      const i = content.indexOf(t);
      if (i >= 0 && (pos === -1 || i < pos)) pos = i;
    }
    const start = pos === -1 ? 0 : Math.max(0, pos - 40);
    const text = content.slice(start, start + maxLen).replace(/\n/g, ' ');
    return `${start > 0 ? '…' : ''}${text}${start + maxLen < content.length ? '…' : ''}`;
  }
}

export const retrieveService = new RetrieveService();
