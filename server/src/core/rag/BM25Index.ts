import { db } from '../../db/client.js';
import { tokenize } from './EmbeddingClient.js';

interface IndexedChunk {
  id: string;
  tokens: string[];
  length: number;
}

export interface BM25Hit {
  chunkId: string;
  score: number;
}

/** 内存 BM25 索引（启动时从 chunks 表构建，文档索引变更后可增量刷新） */
export class BM25Index {
  private indexes = new Map<string, { chunks: IndexedChunk[]; df: Map<string, number>; avgLen: number }>();

  rebuild(knowledgeBaseId?: string): void {
    const rows = (knowledgeBaseId
      ? db.prepare('SELECT id, knowledge_base_id, content FROM chunks WHERE knowledge_base_id = ?').all(knowledgeBaseId)
      : db.prepare('SELECT id, knowledge_base_id, content FROM chunks').all()) as Array<{
        id: string; knowledge_base_id: string; content: string;
      }>;

    const grouped = new Map<string, IndexedChunk[]>();
    for (const row of rows) {
      if (!grouped.has(row.knowledge_base_id)) grouped.set(row.knowledge_base_id, []);
      const tokens = tokenize(row.content);
      grouped.get(row.knowledge_base_id)!.push({ id: row.id, tokens, length: tokens.length });
    }

    for (const [kb, chunks] of grouped) {
      const df = new Map<string, number>();
      for (const c of chunks) {
        for (const token of new Set(c.tokens)) df.set(token, (df.get(token) ?? 0) + 1);
      }
      const avgLen = chunks.reduce((s, c) => s + c.length, 0) / (chunks.length || 1);
      this.indexes.set(kb, { chunks, df, avgLen });
    }
  }

  /** 单个知识库重建时不需要清其它库 */
  rebuildKb(kbId: string): void {
    this.indexes.delete(kbId);
    this.rebuild(kbId);
  }

  search(query: string, knowledgeBaseId: string, topK = 20): BM25Hit[] {
    const index = this.indexes.get(knowledgeBaseId);
    if (!index || !index.chunks.length) return [];
    const queryTokens = tokenize(query);
    if (!queryTokens.length) return [];

    const k1 = 1.5;
    const b = 0.75;
    const N = index.chunks.length;
    const hits: BM25Hit[] = [];

    for (const chunk of index.chunks) {
      const tf = new Map<string, number>();
      for (const t of chunk.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      let score = 0;
      for (const qt of queryTokens) {
        const freq = tf.get(qt) ?? 0;
        if (!freq) continue;
        const df = index.df.get(qt) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const norm = freq + k1 * (1 - b + b * (chunk.length / (index.avgLen || 1)));
        score += idf * (freq * (k1 + 1)) / norm;
      }
      if (score > 0) hits.push({ chunkId: chunk.id, score });
    }

    return hits.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  stats(knowledgeBaseId: string): { chunks: number; avgLength: number } {
    const index = this.indexes.get(knowledgeBaseId);
    return { chunks: index?.chunks.length ?? 0, avgLength: index?.avgLen ?? 0 };
  }
}

export const bm25Index = new BM25Index();
