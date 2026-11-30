import { db } from '../../db/client.js';
import { cosineSimilarity } from './EmbeddingClient.js';

export interface VectorHit {
  chunkId: string;
  score: number;
}

function decodeEmbedding(blob: Buffer | Uint8Array | null): number[] {
  if (!blob) return [];
  const copy = blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength);
  return Array.from(new Float32Array(copy));
}

/** 暴力向量检索（演示规模足够；生产可换 sqlite-vec / FAISS） */
export class VectorIndex {
  search(queryEmbedding: number[], knowledgeBaseId: string, topK = 20): VectorHit[] {
    const rows = db.prepare(`
      SELECT id, embedding FROM chunks
      WHERE knowledge_base_id = ? AND embedding IS NOT NULL
    `).all(knowledgeBaseId) as Array<{ id: string; embedding: Buffer }>;

    const hits: VectorHit[] = [];
    for (const row of rows) {
      const score = cosineSimilarity(queryEmbedding, decodeEmbedding(row.embedding));
      if (score > 0) hits.push({ chunkId: row.id, score });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  encode(vector: number[]): Buffer {
    return Buffer.from(new Float32Array(vector).buffer);
  }
}

export const vectorIndex = new VectorIndex();
