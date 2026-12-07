import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { config } from '../../config/index.js';
import { knowledgeRepository } from '../../db/repositories/KnowledgeRepository.js';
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

/** 动态字段更新白名单：仅把业务字段映射为数据库列名，SQL 由 Repository 生成。 */
const KB_UPDATE_COLUMNS: Record<string, string> = {
  name: 'name',
  description: 'description',
  chunkSize: 'chunk_size',
  chunkOverlap: 'chunk_overlap',
  topK: 'top_k',
  similarityThreshold: 'similarity_threshold',
  rerankEnabled: 'rerank_enabled',
};

export class RagService {
  // ---------- 知识库 ----------
  listKnowledgeBases(tenantId: string): unknown[] {
    return knowledgeRepository.listKnowledgeBases(tenantId);
  }

  createKnowledgeBase(tenantId: string, input: CreateKbInput) {
    if (!input.name?.trim()) throw new ApiError(40001, 400, '知识库名称不能为空');
    const id = `kb_${nanoid(10)}`;
    try {
      knowledgeRepository.createKnowledgeBase({
        id,
        tenantId,
        name: input.name.trim(),
        description: input.description ?? null,
        chunkSize: input.chunkSize ?? 500,
        chunkOverlap: input.chunkOverlap ?? 50,
        topK: input.topK ?? 5,
        similarityThreshold: input.similarityThreshold ?? config.ragSimilarityThreshold,
        rerankEnabled: input.rerankEnabled === false ? 0 : 1,
      });
    } catch (err) {
      if (String(err).includes('UNIQUE')) throw new ApiError(40901, 409, '知识库名称已存在');
      throw err;
    }
    return knowledgeRepository.getKnowledgeBase(id);
  }

  updateKnowledgeBase(tenantId: string, id: string, patch: Partial<CreateKbInput>) {
    this.getKb(tenantId, id);
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const column = KB_UPDATE_COLUMNS[key];
      if (!column) continue;
      fields[column] = key === 'rerankEnabled' ? (value ? 1 : 0) : value;
    }
    if (Object.keys(fields).length) knowledgeRepository.updateKnowledgeBase(id, tenantId, fields);
    return this.getKb(tenantId, id);
  }

  deleteKnowledgeBase(tenantId: string, id: string) {
    this.getKb(tenantId, id);
    knowledgeRepository.deleteKnowledgeBase(id, tenantId);
    bm25Index.rebuild();
    return { deleted: true };
  }

  private getKb(tenantId: string, id: string) {
    const kb = knowledgeRepository.getKnowledgeBase(id, tenantId);
    if (!kb) throw new ApiError(40401, 404, '知识库不存在');
    return kb;
  }

  // ---------- 文档 ----------
  listDocuments(tenantId: string, kbId: string) {
    this.getKb(tenantId, kbId);
    return knowledgeRepository.listDocuments(kbId, tenantId);
  }

  async uploadDocument(tenantId: string, kbId: string, input: UploadInput, userId: string | null) {
    const kb = this.getKb(tenantId, kbId);
    const buffer = Buffer.from(input.base64, 'base64');
    if (!buffer.length) throw new ApiError(40001, 400, '文件内容为空');
    if (buffer.length > 20 * 1024 * 1024) throw new ApiError(40001, 400, '文件不能超过 20MB');

    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');
    const existing = knowledgeRepository.findDocumentByHash(kbId, contentHash);
    if (existing) throw new ApiError(40902, 409, '文档内容重复，已存在相同文件');

    const id = `doc_${nanoid(10)}`;
    const uploadDir = path.join(config.dbPath, '..', 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    const ext = input.name.split('.').pop()?.toLowerCase() ?? 'txt';
    const storagePath = path.join(uploadDir, `${id}.${ext}`);
    fs.writeFileSync(storagePath, buffer);

    knowledgeRepository.insertDocument({
      id,
      tenantId,
      knowledgeBaseId: kbId,
      name: input.name,
      fileType: input.mimeType ?? ext,
      fileSize: buffer.length,
      contentHash,
      storagePath,
      status: 'uploaded',
      createdBy: userId,
    });

    return this.indexDocument(tenantId, id, kb.chunk_size, kb.chunk_overlap);
  }

  async indexDocument(tenantId: string, docId: string, chunkSize?: number, overlap?: number) {
    const doc = knowledgeRepository.getDocument(docId, tenantId);
    if (!doc) throw new ApiError(40401, 404, '文档不存在');

    const setStatus = (status: string, error?: string) =>
      knowledgeRepository.setDocumentStatus(docId, status, error);

    try {
      setStatus('parsing');
      const buffer = fs.readFileSync(doc.storage_path);
      const parsed = await documentParser.parse(buffer, doc.name);
      if (!parsed.text) throw new Error('文档解析结果为空');

      setStatus('chunking');
      const drafts = chunker.chunk({
        documentId: doc.id,
        documentName: doc.name,
        content: parsed.text,
        chunkSize,
        overlap,
      });
      if (!drafts.length) throw new Error('未生成任何分块');

      setStatus('embedding');
      const vectors = await embeddingClient.embed(drafts.map((d) => d.content));
      const embeddingModel =
        embeddingClient.mode === 'api' ? config.embeddingModel : 'local-hash-v1';

      knowledgeRepository.replaceDocumentChunks({
        documentId: docId,
        knowledgeBaseId: doc.knowledge_base_id,
        tenantId,
        chunks: drafts.map((d, i) => ({
          id: `ch_${nanoid(12)}`,
          content: d.content,
          chunkIndex: d.chunkIndex,
          tokenCount: d.tokenCount,
          metadata: JSON.stringify(d.metadata),
          embeddingModel,
          embedding: vectorIndex.encode(vectors[i]),
        })),
      });

      bm25Index.rebuildKb(doc.knowledge_base_id);
      return knowledgeRepository.getDocumentById(docId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus('failed', msg);
      throw new ApiError(50002, 500, `文档索引失败: ${msg}`);
    }
  }

  async reindexDocument(tenantId: string, docId: string) {
    const doc = knowledgeRepository.getDocument(docId, tenantId);
    if (!doc) throw new ApiError(40401, 404, '文档不存在');
    const kb = this.getKb(tenantId, doc.knowledge_base_id);
    return this.indexDocument(tenantId, docId, kb.chunk_size, kb.chunk_overlap);
  }

  deleteDocument(tenantId: string, docId: string) {
    const doc = knowledgeRepository.getDocument(docId, tenantId);
    if (!doc) throw new ApiError(40401, 404, '文档不存在');
    knowledgeRepository.deleteDocumentAndRefreshStats(docId, doc.knowledge_base_id);
    try {
      fs.unlinkSync(doc.storage_path);
    } catch {
      /* 文件已删除则忽略 */
    }
    bm25Index.rebuildKb(doc.knowledge_base_id);
    return { deleted: true };
  }

  listChunks(tenantId: string, kbId: string, documentId?: string) {
    this.getKb(tenantId, kbId);
    return knowledgeRepository.listChunksByKnowledgeBase(kbId, documentId);
  }

  async search(
    tenantId: string,
    kbId: string,
    query: string,
    options?: {
      topK?: number;
      threshold?: number;
      rerank?: boolean;
    },
  ): Promise<RetrieveResult> {
    this.getKb(tenantId, kbId);
    return retrieveService.retrieve(query, kbId, options);
  }
}

export const ragService = new RagService();
