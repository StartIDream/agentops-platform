import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { config } from '../../config/index.js';
import { db } from '../../db/client.js';
import { ApiError } from '../../types/index.js';
import { bm25Index } from './BM25Index.js';
import { chunker } from './Chunker.js';
import { documentParser } from './DocumentParser.js';
import { embeddingClient } from './EmbeddingClient.js';
import { retrieveService, type RetrieveResult } from './RetrieveService.js';
import { vectorIndex } from './VectorIndex.js';

export interface CreateKbInput {
  name: string;
  description?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  topK?: number;
  similarityThreshold?: number;
  rerankEnabled?: boolean;
}

export interface UploadInput {
  name: string;
  base64: string;
  mimeType?: string;
}

export class RagService {
  // ---------- 知识库 ----------
  listKnowledgeBases(tenantId: string): unknown[] {
    return db.prepare(`
      SELECT kb.*,
        (SELECT COUNT(*) FROM documents d WHERE d.knowledge_base_id = kb.id AND d.status = 'ready') AS ready_docs
      FROM knowledge_bases kb WHERE kb.tenant_id = ? ORDER BY kb.created_at DESC
    `).all(tenantId);
  }

  createKnowledgeBase(tenantId: string, input: CreateKbInput) {
    if (!input.name?.trim()) throw new ApiError(40001, 400, '知识库名称不能为空');
    const id = `kb_${nanoid(10)}`;
    try {
      db.prepare(`INSERT INTO knowledge_bases
        (id, tenant_id, name, description, chunk_size, chunk_overlap, top_k, similarity_threshold, rerank_enabled, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready')`)
        .run(id, tenantId, input.name.trim(), input.description ?? null,
          input.chunkSize ?? 500, input.chunkOverlap ?? 50, input.topK ?? 5,
          input.similarityThreshold ?? config.ragSimilarityThreshold,
          input.rerankEnabled === false ? 0 : 1);
    } catch (err) {
      if (String(err).includes('UNIQUE')) throw new ApiError(40901, 409, '知识库名称已存在');
      throw err;
    }
    return db.prepare('SELECT * FROM knowledge_bases WHERE id = ?').get(id);
  }

  updateKnowledgeBase(tenantId: string, id: string, patch: Partial<CreateKbInput>) {
    this.getKb(tenantId, id);
    const allowed: Record<string, string> = {
      name: 'name', description: 'description', chunkSize: 'chunk_size',
      chunkOverlap: 'chunk_overlap', topK: 'top_k',
      similarityThreshold: 'similarity_threshold', rerankEnabled: 'rerank_enabled',
    };
    const entries = Object.entries(patch).filter(([k]) => allowed[k]);
    if (!entries.length) return this.getKb(tenantId, id);
    const sets = entries.map(([k]) => `${allowed[k]} = ?`).join(', ');
    const values = entries.map(([k, v]) => {
      if (k === 'rerankEnabled') return v ? 1 : 0;
      return v;
    });
    db.prepare(`UPDATE knowledge_bases SET ${sets}, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
      .run(...values, id, tenantId);
    return this.getKb(tenantId, id);
  }

  deleteKnowledgeBase(tenantId: string, id: string) {
    this.getKb(tenantId, id);
    db.prepare('DELETE FROM knowledge_bases WHERE id = ? AND tenant_id = ?').run(id, tenantId);
    bm25Index.rebuild();
    return { deleted: true };
  }

  private getKb(tenantId: string, id: string) {
    const kb = db.prepare('SELECT * FROM knowledge_bases WHERE id = ? AND tenant_id = ?').get(id, tenantId) as
      | Record<string, unknown> | undefined;
    if (!kb) throw new ApiError(40401, 404, '知识库不存在');
    return kb;
  }

  // ---------- 文档 ----------
  listDocuments(tenantId: string, kbId: string) {
    this.getKb(tenantId, kbId);
    return db.prepare(`SELECT id, name, file_type, file_size, status, chunk_count, version, error, created_at
      FROM documents WHERE knowledge_base_id = ? AND tenant_id = ? ORDER BY created_at DESC`).all(kbId, tenantId);
  }

  async uploadDocument(tenantId: string, kbId: string, input: UploadInput, userId: string | null) {
    const kb = this.getKb(tenantId, kbId) as { chunk_size: number; chunk_overlap: number };
    const buffer = Buffer.from(input.base64, 'base64');
    if (!buffer.length) throw new ApiError(40001, 400, '文件内容为空');
    if (buffer.length > 20 * 1024 * 1024) throw new ApiError(40001, 400, '文件不能超过 20MB');

    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');
    const existing = db.prepare(`SELECT id FROM documents WHERE knowledge_base_id = ? AND content_hash = ?`)
      .get(kbId, contentHash) as { id: string } | undefined;
    if (existing) throw new ApiError(40902, 409, '文档内容重复，已存在相同文件');

    const id = `doc_${nanoid(10)}`;
    const uploadDir = path.join(config.dbPath, '..', 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    const ext = input.name.split('.').pop()?.toLowerCase() ?? 'txt';
    const storagePath = path.join(uploadDir, `${id}.${ext}`);
    fs.writeFileSync(storagePath, buffer);

    db.prepare(`INSERT INTO documents
      (id, knowledge_base_id, tenant_id, name, file_type, file_size, storage_path, content_hash, status, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploaded', ?)`)
      .run(id, kbId, tenantId, input.name, input.mimeType ?? ext, buffer.length,
        storagePath, contentHash, userId);

    return this.indexDocument(tenantId, id, kb.chunk_size, kb.chunk_overlap);
  }

  async indexDocument(tenantId: string, docId: string, chunkSize?: number, overlap?: number) {
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND tenant_id = ?').get(docId, tenantId) as
      | { id: string; knowledge_base_id: string; storage_path: string; name: string; status: string }
      | undefined;
    if (!doc) throw new ApiError(40401, 404, '文档不存在');

    const setStatus = (status: string, error?: string) => db.prepare(
      'UPDATE documents SET status = ?, error = ?, updated_at = datetime(\'now\') WHERE id = ?',
    ).run(status, error ?? null, docId);

    try {
      setStatus('parsing');
      const buffer = fs.readFileSync(doc.storage_path);
      const parsed = await documentParser.parse(buffer, doc.name);
      if (!parsed.text) throw new Error('文档解析结果为空');

      setStatus('chunking');
      const drafts = chunker.chunk({
        documentId: doc.id, documentName: doc.name, content: parsed.text,
        chunkSize, overlap,
      });
      if (!drafts.length) throw new Error('未生成任何分块');

      setStatus('embedding');
      const vectors = await embeddingClient.embed(drafts.map((d) => d.content));

      const tx = db.transaction(() => {
        db.prepare('DELETE FROM chunks WHERE document_id = ?').run(docId);
        const insert = db.prepare(`INSERT INTO chunks
          (id, knowledge_base_id, document_id, tenant_id, content, chunk_index, token_count, metadata, embedding, embedding_model)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        drafts.forEach((d, i) => {
          insert.run(`ch_${nanoid(12)}`, doc.knowledge_base_id, docId, tenantId,
            d.content, d.chunkIndex, d.tokenCount, JSON.stringify(d.metadata),
            vectorIndex.encode(vectors[i]), embeddingClient.mode === 'api' ? config.embeddingModel : 'local-hash-v1');
        });
        db.prepare(`UPDATE documents SET status = 'ready', chunk_count = ?, error = NULL, updated_at = datetime('now') WHERE id = ?`)
          .run(drafts.length, docId);
        db.prepare(`UPDATE knowledge_bases SET
          doc_count = (SELECT COUNT(*) FROM documents WHERE knowledge_base_id = ? AND status = 'ready'),
          chunk_count = (SELECT COUNT(*) FROM chunks WHERE knowledge_base_id = ?),
          updated_at = datetime('now') WHERE id = ?`)
          .run(doc.knowledge_base_id, doc.knowledge_base_id, doc.knowledge_base_id);
      });
      tx();

      bm25Index.rebuildKb(doc.knowledge_base_id);
      return db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus('failed', msg);
      throw new ApiError(50002, 500, `文档索引失败: ${msg}`);
    }
  }

  async reindexDocument(tenantId: string, docId: string) {
    const doc = db.prepare('SELECT knowledge_base_id FROM documents WHERE id = ? AND tenant_id = ?')
      .get(docId, tenantId) as { knowledge_base_id: string } | undefined;
    if (!doc) throw new ApiError(40401, 404, '文档不存在');
    const kb = this.getKb(tenantId, doc.knowledge_base_id) as { chunk_size: number; chunk_overlap: number };
    return this.indexDocument(tenantId, docId, kb.chunk_size, kb.chunk_overlap);
  }

  deleteDocument(tenantId: string, docId: string) {
    const doc = db.prepare('SELECT knowledge_base_id, storage_path FROM documents WHERE id = ? AND tenant_id = ?')
      .get(docId, tenantId) as { knowledge_base_id: string; storage_path: string } | undefined;
    if (!doc) throw new ApiError(40401, 404, '文档不存在');
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM documents WHERE id = ?').run(docId);
      db.prepare(`UPDATE knowledge_bases SET
        doc_count = (SELECT COUNT(*) FROM documents WHERE knowledge_base_id = ? AND status = 'ready'),
        chunk_count = (SELECT COUNT(*) FROM chunks WHERE knowledge_base_id = ?) WHERE id = ?`)
        .run(doc.knowledge_base_id, doc.knowledge_base_id, doc.knowledge_base_id);
    });
    tx();
    try { fs.unlinkSync(doc.storage_path); } catch { /* 文件已删除则忽略 */ }
    bm25Index.rebuildKb(doc.knowledge_base_id);
    return { deleted: true };
  }

  listChunks(tenantId: string, kbId: string, documentId?: string) {
    this.getKb(tenantId, kbId);
    return db.prepare(`SELECT id, document_id, content, chunk_index, token_count, metadata, embedding_model, created_at
      FROM chunks WHERE knowledge_base_id = ? ${documentId ? 'AND document_id = ?' : ''}
      ORDER BY document_id, chunk_index`)
      .all(...(documentId ? [kbId, documentId] : [kbId]));
  }

  async search(tenantId: string, kbId: string, query: string, options?: {
    topK?: number; threshold?: number; rerank?: boolean;
  }): Promise<RetrieveResult> {
    this.getKb(tenantId, kbId);
    return retrieveService.retrieve(query, kbId, options);
  }
}

export const ragService = new RagService();
