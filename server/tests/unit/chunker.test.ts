import { describe, expect, it } from 'vitest';
import { Chunker } from '../../src/core/rag/Chunker.js';

const chunker = new Chunker();
const input = (content: string, chunkSize = 100, overlap = 0) => ({
  documentId: 'doc_1',
  documentName: 'demo.md',
  content,
  chunkSize,
  overlap,
});

describe('Chunker', () => {
  it('returns no chunks for empty content', () => {
    expect(chunker.chunk(input(''))).toEqual([]);
  });

  it('keeps content that exactly matches the chunk size as one chunk', () => {
    const content = 'a'.repeat(100);
    const chunks = chunker.chunk(input(content));

    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toBe(content);
    expect(chunks[0].chunkIndex).toBe(0);
    expect(chunks[0].tokenCount).toBe(50);
  });

  it('hard-splits a long unbroken string at the requested boundary', () => {
    const chunks = chunker.chunk(input('a'.repeat(250)));

    expect(chunks.map((chunk) => chunk.content.length)).toEqual([100, 100, 50]);
    expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual([0, 1, 2]);
  });

  it('prepends the previous chunk tail as overlap', () => {
    const chunks = chunker.chunk(input(`${'a'.repeat(100)}${'b'.repeat(80)}`, 100, 20));

    expect(chunks).toHaveLength(2);
    expect(chunks[1].content).toBe(`…${'a'.repeat(20)}\n${'b'.repeat(80)}`);
    expect(chunks[1].tokenCount).toBe(Math.ceil(chunks[1].content.length / 2));
  });

  it('clamps overlap to one third of the chunk size', () => {
    const chunks = chunker.chunk(input(`${'a'.repeat(100)}${'b'.repeat(80)}`, 100, 100));
    const clampedOverlap = Math.floor(100 / 3);

    expect(chunks[1].content.startsWith(`…${'a'.repeat(clampedOverlap)}\n`)).toBe(true);
  });

  it('retains heading context without merging separate sections', () => {
    const chunks = chunker.chunk(input('# 第一章\n甲内容\n\n# 第二章\n乙内容', 80, 10));

    expect(chunks).toHaveLength(2);
    expect(chunks[0].content).toBe('[第一章]\n甲内容');
    expect(chunks[1].content).toContain('[第二章]\n乙内容');
    expect(chunks[1].metadata.heading).toBe('第二章');
  });
});
