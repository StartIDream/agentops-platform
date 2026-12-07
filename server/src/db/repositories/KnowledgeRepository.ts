import { db } from '../client.js';
import { BaseRepository } from './BaseRepository.js';

export interface ChunkRow {
  id: string;
  document_id: string;
  knowledge_base_id: string;
  content: string;
  metadata?: string;
}

export type KnowledgeBaseRow = {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  embedding_model: string;
  chunk_size: number;
  chunk_overlap: number;
  top_k: number;
  similarity_threshold: number;
  rerank_enabled: number;
  status: string;
  doc_count: number;
  chunk_count: number;
  created_at: string;
  updated_at: string;
};

export type DocumentRow = {
  id: string;
  knowledge_base_id: string;
  tenant_id: string;
  name: string;
  file_type: string;
  file_size: number;
  storage_path: string;
  content_hash: string | null;
  status: string;
  chunk_count: number;
  version: number;
  error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type InsertChunkInput = {
  id: string;
  documentId: string;
  knowledgeBaseId: string;
  tenantId: string;
  content: string;
  chunkIndex: number;
  tokenCount: number;
  metadata: string;
  embeddingModel: string;
  embedding: Buffer | null;
};

/** knowledge_bases / documents / chunks 的数据访问边界。 */
class KnowledgeRepository extends BaseRepository {
  listKnowledgeBases(tenantId: string) {
    return this.queryAll(
      `SELECT kb.*,
      (SELECT COUNT(*) FROM documents d WHERE d.knowledge_base_id = kb.id AND d.status = 'ready') AS ready_docs
      FROM knowledge_bases kb WHERE kb.tenant_id = ? ORDER BY kb.created_at DESC`,
      tenantId,
    );
  }

  getKnowledgeBase(id: string, tenantId?: string): KnowledgeBaseRow | undefined {
    return tenantId
      ? this.queryOne<KnowledgeBaseRow>(
          'SELECT * FROM knowledge_bases WHERE id = ? AND tenant_id = ?',
          id,
          tenantId,
        )
      : this.queryOne<KnowledgeBaseRow>('SELECT * FROM knowledge_bases WHERE id = ?', id);
  }

  createKnowledgeBase(input: {
    id: string;
    tenantId: string;
    name: string;
    description?: string | null;
    chunkSize?: number;
    chunkOverlap?: number;
    topK?: number;
    similarityThreshold?: number;
    rerankEnabled?: number;
  }): void {
    this.execute(
      `INSERT INTO knowledge_bases
      (id, tenant_id, name, description, chunk_size, chunk_overlap, top_k,
       similarity_threshold, rerank_enabled, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', datetime('now'), datetime('now'))`,
      input.id,
      input.tenantId,
      input.name,
      input.description ?? null,
      input.chunkSize ?? 500,
      input.chunkOverlap ?? 50,
      input.topK ?? 5,
      input.similarityThreshold ?? 0.65,
      input.rerankEnabled ?? 1,
    );
  }

  updateKnowledgeBase(id: string, tenantId: string, fields: Record<string, unknown>): number {
    const allowed = new Set([
      'name',
      'description',
      'chunk_size',
      'chunk_overlap',
      'top_k',
      'similarity_threshold',
      'rerank_enabled',
      'status',
      'doc_count',
      'chunk_count',
    ]);
    const entries = Object.entries(fields).filter(([key]) => allowed.has(key));
    if (!entries.length) return 0;
    const sets = [...entries.map(([key]) => `${key} = ?`), "updated_at = datetime('now')"];
    return this.execute(
      `UPDATE knowledge_bases SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`,
      ...entries.map(([, value]) => value),
      id,
      tenantId,
    ).changes;
  }

  deleteKnowledgeBase(id: string, tenantId: string): number {
    return this.execute('DELETE FROM knowledge_bases WHERE id = ? AND tenant_id = ?', id, tenantId)
      .changes;
  }

  listDocuments(knowledgeBaseId: string, tenantId: string) {
    return this.queryAll(
      `SELECT id, name, file_type, file_size, status, chunk_count, version, error, created_at
      FROM documents WHERE knowledge_base_id = ? AND tenant_id = ? ORDER BY created_at DESC`,
      knowledgeBaseId,
      tenantId,
    );
  }

  getDocument(id: string, tenantId: string): DocumentRow | undefined {
    return this.queryOne<DocumentRow>(
      'SELECT * FROM documents WHERE id = ? AND tenant_id = ?',
      id,
      tenantId,
    );
  }

  getDocumentById(id: string): DocumentRow | undefined {
    return this.queryOne<DocumentRow>('SELECT * FROM documents WHERE id = ?', id);
  }

  findDocumentByHash(knowledgeBaseId: string, hash: string) {
    return this.queryOne(
      'SELECT id FROM documents WHERE knowledge_base_id = ? AND content_hash = ?',
      knowledgeBaseId,
      hash,
    );
  }

  insertDocument(input: {
    id: string;
    tenantId: string;
    knowledgeBaseId: string;
    name: string;
    fileType: string;
    fileSize: number;
    contentHash: string;
    storagePath: string;
    version?: number;
    status?: string;
    createdBy?: string | null;
  }): void {
    this.execute(
      `INSERT INTO documents
      (id, tenant_id, knowledge_base_id, name, file_type, file_size, content_hash,
       storage_path, status, version, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      input.id,
      input.tenantId,
      input.knowledgeBaseId,
      input.name,
      input.fileType,
      input.fileSize,
      input.contentHash,
      input.storagePath,
      input.status ?? 'uploaded',
      input.version ?? 1,
      input.createdBy ?? null,
    );
  }

  setDocumentStatus(id: string, status: string, error?: string | null): void {
    this.execute(
      "UPDATE documents SET status = ?, error = ?, updated_at = datetime('now') WHERE id = ?",
      status,
      error ?? null,
      id,
    );
  }

  setDocumentReady(id: string, chunkCount: number): void {
    this.execute(
      `UPDATE documents SET status = 'ready', chunk_count = ?, error = NULL,
      updated_at = datetime('now') WHERE id = ?`,
      chunkCount,
      id,
    );
  }

  deleteChunksByDocument(documentId: string): void {
    this.execute('DELETE FROM chunks WHERE document_id = ?', documentId);
  }

  insertChunk(input: InsertChunkInput): void {
    this.execute(
      `INSERT INTO chunks
      (id, document_id, knowledge_base_id, tenant_id, content, chunk_index, token_count,
       metadata, embedding_model, embedding, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      input.id,
      input.documentId,
      input.knowledgeBaseId,
      input.tenantId,
      input.content,
      input.chunkIndex,
      input.tokenCount,
      input.metadata,
      input.embeddingModel,
      input.embedding,
    );
  }

  /** 单个事务内替换文档分块、标记文档就绪并刷新知识库统计。 */
  replaceDocumentChunks(input: {
    documentId: string;
    knowledgeBaseId: string;
    tenantId: string;
    chunks: Array<Omit<InsertChunkInput, 'documentId' | 'knowledgeBaseId' | 'tenantId'>>;
  }): void {
    db.transaction(() => {
      this.deleteChunksByDocument(input.documentId);
      for (const chunk of input.chunks) {
        this.insertChunk({
          ...chunk,
          documentId: input.documentId,
          knowledgeBaseId: input.knowledgeBaseId,
          tenantId: input.tenantId,
        });
      }
      this.setDocumentReady(input.documentId, input.chunks.length);
      this.updateKnowledgeBaseStats(input.knowledgeBaseId);
    })();
  }

  /** 删除文档并刷新统计（chunks 依赖外键级联删除）。 */
  deleteDocumentAndRefreshStats(documentId: string, knowledgeBaseId: string): void {
    db.transaction(() => {
      this.deleteDocument(documentId);
      this.updateKnowledgeBaseStats(knowledgeBaseId);
    })();
  }

  updateKnowledgeBaseStats(knowledgeBaseId: string): void {
    this.execute(
      `UPDATE knowledge_bases SET
      doc_count = (SELECT COUNT(*) FROM documents WHERE knowledge_base_id = ? AND status = 'ready'),
      chunk_count = (SELECT COUNT(*) FROM chunks WHERE knowledge_base_id = ?),
      updated_at = datetime('now') WHERE id = ?`,
      knowledgeBaseId,
      knowledgeBaseId,
      knowledgeBaseId,
    );
  }

  deleteDocument(id: string): number {
    return this.execute('DELETE FROM documents WHERE id = ?', id).changes;
  }

  listChunks(documentId: string) {
    return this.queryAll(
      `SELECT id, document_id, content, chunk_index, token_count, metadata,
      embedding_model, created_at FROM chunks WHERE document_id = ? ORDER BY chunk_index`,
      documentId,
    );
  }

  listChunksByKnowledgeBase(knowledgeBaseId: string, documentId?: string) {
    return documentId
      ? this.queryAll(
          `SELECT id, document_id, content, chunk_index, token_count, metadata,
          embedding_model, created_at FROM chunks
          WHERE knowledge_base_id = ? AND document_id = ? ORDER BY document_id, chunk_index`,
          knowledgeBaseId,
          documentId,
        )
      : this.queryAll(
          `SELECT id, document_id, content, chunk_index, token_count, metadata,
          embedding_model, created_at FROM chunks
          WHERE knowledge_base_id = ? ORDER BY document_id, chunk_index`,
          knowledgeBaseId,
        );
  }

  chunksForBM25(knowledgeBaseId?: string): ChunkRow[] {
    return knowledgeBaseId
      ? this.queryAll<ChunkRow>(
          'SELECT id, knowledge_base_id, content FROM chunks WHERE knowledge_base_id = ?',
          knowledgeBaseId,
        )
      : this.queryAll<ChunkRow>('SELECT id, knowledge_base_id, content FROM chunks');
  }

  chunksByIds(ids: string[]): ChunkRow[] {
    if (!ids.length) return [];
    return this.queryAll<ChunkRow>(
      `SELECT id, document_id, knowledge_base_id, content, metadata
      FROM chunks WHERE id IN (${ids.map(() => '?').join(',')})`,
      ...ids,
    );
  }

  documentName(id: string): string | null {
    return (
      this.queryOne<{ name: string }>('SELECT name FROM documents WHERE id = ?', id)?.name ?? null
    );
  }

  chunksWithEmbeddings(knowledgeBaseId: string): Array<{ id: string; embedding: Buffer }> {
    return this.queryAll<{ id: string; embedding: Buffer }>(
      `SELECT id, embedding
      FROM chunks WHERE knowledge_base_id = ? AND embedding IS NOT NULL`,
      knowledgeBaseId,
    );
  }
}

export const knowledgeRepository = new KnowledgeRepository();
