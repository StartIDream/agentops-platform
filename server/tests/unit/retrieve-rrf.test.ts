import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDb } from '../../src/db/client.js';
import { bm25Index } from '../../src/core/rag/BM25Index.js';
import { embeddingClient } from '../../src/core/rag/EmbeddingClient.js';
import { RetrieveService } from '../../src/core/rag/RetrieveService.js';
import { vectorIndex } from '../../src/core/rag/VectorIndex.js';

const service = new RetrieveService();

function seedChunks() {
  db.prepare(
    `INSERT INTO knowledge_bases (id, tenant_id, name, top_k, similarity_threshold, rerank_enabled)
    VALUES ('kb_rrf', 'demo', 'RRF test KB', 3, 0, 0)`,
  ).run();
  db.prepare(
    `INSERT INTO documents (id, knowledge_base_id, tenant_id, name, file_type)
    VALUES ('doc_rrf', 'kb_rrf', 'demo', 'RRF.md', 'md')`,
  ).run();
  const insert = db.prepare(`INSERT INTO chunks
    (id, knowledge_base_id, document_id, tenant_id, content, chunk_index, metadata)
    VALUES (?, 'kb_rrf', 'doc_rrf', 'demo', ?, ?, ?)`);
  insert.run('chunk_a', 'refund policy alpha', 0, '{"heading":"A"}');
  insert.run('chunk_b', 'refund policy beta', 1, '{"heading":"B"}');
  insert.run('chunk_c', 'shipping policy gamma', 2, '{invalid-json');
}

beforeAll(() => initDb());
beforeEach(() => {
  db.prepare("DELETE FROM chunks WHERE knowledge_base_id = 'kb_rrf'").run();
  db.prepare("DELETE FROM documents WHERE id = 'doc_rrf'").run();
  db.prepare("DELETE FROM knowledge_bases WHERE id = 'kb_rrf'").run();
  seedChunks();
  vi.spyOn(embeddingClient, 'embedOne').mockResolvedValue([1, 0]);
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => db.close());

describe('RetrieveService RRF', () => {
  it('computes reciprocal rank scores through the public API', async () => {
    vi.spyOn(bm25Index, 'search').mockReturnValue([
      { chunkId: 'chunk_a', score: 3 },
      { chunkId: 'chunk_b', score: 2 },
    ]);
    vi.spyOn(vectorIndex, 'search').mockReturnValue([
      { chunkId: 'chunk_b', score: 0.9 },
      { chunkId: 'chunk_c', score: 0.8 },
    ]);

    const result = await service.retrieve('refund', 'kb_rrf', { rerank: false });
    const fused = result.chunks.find((chunk) => chunk.chunkId === 'chunk_b')!;

    expect(fused.rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 12);
    expect(fused.score).toBeCloseTo(fused.rrfScore / (2 / 61), 12);
    expect(fused.bm25Score).toBe(2);
    expect(fused.vectorScore).toBe(0.9);
    expect(result.stages).toEqual({ bm25: 2, vector: 2, fused: 3, reranked: 0 });
  });

  it('returns chunks in descending fused-score order', async () => {
    vi.spyOn(bm25Index, 'search').mockReturnValue([
      { chunkId: 'chunk_a', score: 3 },
      { chunkId: 'chunk_b', score: 2 },
    ]);
    vi.spyOn(vectorIndex, 'search').mockReturnValue([
      { chunkId: 'chunk_b', score: 0.9 },
      { chunkId: 'chunk_c', score: 0.8 },
    ]);

    const result = await service.retrieve('refund', 'kb_rrf', { rerank: false });

    expect(result.chunks.map((chunk) => chunk.chunkId)).toEqual(['chunk_b', 'chunk_a', 'chunk_c']);
  });

  it('returns low confidence when both retrieval routes are empty', async () => {
    vi.spyOn(bm25Index, 'search').mockReturnValue([]);
    vi.spyOn(vectorIndex, 'search').mockReturnValue([]);

    const result = await service.retrieve('unknown', 'kb_rrf', { rerank: false });

    expect(result.chunks).toEqual([]);
    expect(result.lowConfidence).toBe(true);
    expect(result.stages.fused).toBe(0);
  });

  it('runs heuristic reranking and tolerates invalid chunk metadata', async () => {
    vi.spyOn(bm25Index, 'search').mockReturnValue([
      { chunkId: 'chunk_a', score: 3 },
      { chunkId: 'chunk_b', score: 2 },
      { chunkId: 'chunk_c', score: 1 },
    ]);
    vi.spyOn(vectorIndex, 'search').mockReturnValue([
      { chunkId: 'chunk_c', score: 0.9 },
      { chunkId: 'chunk_b', score: 0.8 },
      { chunkId: 'chunk_a', score: 0.7 },
    ]);

    const result = await service.retrieve('refund', 'kb_rrf', { rerank: true });

    expect(result.chunks).toHaveLength(3);
    expect(result.chunks.every((chunk) => typeof chunk.rerankScore === 'number')).toBe(true);
    expect(result.chunks.find((chunk) => chunk.chunkId === 'chunk_c')?.heading).toBe('');
  });

  it('rejects an unknown knowledge base', async () => {
    await expect(service.retrieve('refund', 'kb_missing')).rejects.toThrow('知识库不存在');
  });
});
