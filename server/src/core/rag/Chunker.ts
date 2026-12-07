export interface ChunkInput {
  documentId: string;
  documentName: string;
  content: string;
  chunkSize?: number;
  overlap?: number;
}

export interface ChunkDraft {
  content: string;
  chunkIndex: number;
  tokenCount: number;
  metadata: Record<string, unknown>;
}

/** 按段落 → 句子 → 字符三级切分，保留 overlap 与标题上下文 */
export class Chunker {
  chunk(input: ChunkInput): ChunkDraft[] {
    const size = Math.max(80, input.chunkSize ?? 500);
    const overlap = Math.max(0, Math.min(input.overlap ?? 50, Math.floor(size / 3)));
    const sections = this.splitByHeading(input.content);
    const drafts: ChunkDraft[] = [];
    let index = 0;

    for (const section of sections) {
      const pieces = this.splitSection(section.body, size);
      for (const piece of pieces) {
        const heading = section.heading ? `[${section.heading}]\n` : '';
        const content = (heading + piece).trim();
        if (!content) continue;
        drafts.push({
          content,
          chunkIndex: index++,
          tokenCount: Math.ceil(content.length / 2),
          metadata: {
            documentId: input.documentId,
            documentName: input.documentName,
            heading: section.heading ?? '',
            charStart: section.start,
          },
        });
      }
    }

    // overlap：在相邻 chunk 之间拼接尾部片段（避免跨 section 拼接导致串段）
    if (overlap > 0) {
      for (let i = 1; i < drafts.length; i++) {
        const prev = drafts[i - 1].content.replace(/^\[[^\]]+\]\n/, '');
        const tail = prev.slice(-overlap);
        if (tail && !drafts[i].content.includes(tail.slice(0, 12))) {
          drafts[i].content = `…${tail}\n${drafts[i].content}`;
          drafts[i].tokenCount = Math.ceil(drafts[i].content.length / 2);
        }
      }
    }
    return drafts;
  }

  /** 提取 Markdown 标题作为段落上下文 */
  private splitByHeading(
    text: string,
  ): Array<{ heading: string | null; body: string; start: number }> {
    const lines = text.split('\n');
    const sections: Array<{ heading: string | null; body: string; start: number }> = [];
    let heading: string | null = null;
    let buf: string[] = [];
    let offset = 0;

    const flush = () => {
      const body = buf.join('\n').trim();
      if (body) sections.push({ heading, body, start: offset });
      offset += buf.join('\n').length + 1;
      buf = [];
    };

    for (const line of lines) {
      const m = line.match(/^#{1,6}\s+(.+)$/);
      if (m) {
        flush();
        heading = m[1].trim();
      } else {
        buf.push(line);
      }
    }
    flush();
    return sections.length ? sections : [{ heading: null, body: text, start: 0 }];
  }

  private splitSection(text: string, size: number): string[] {
    const paragraphs = text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    const out: string[] = [];
    let buffer = '';

    for (const para of paragraphs) {
      if (para.length > size) {
        if (buffer) {
          out.push(buffer);
          buffer = '';
        }
        out.push(...this.splitLongText(para, size));
      } else if ((buffer + '\n\n' + para).length > size) {
        if (buffer) out.push(buffer);
        buffer = para;
      } else {
        buffer = buffer ? `${buffer}\n\n${para}` : para;
      }
    }
    if (buffer) out.push(buffer);
    return out;
  }

  private splitLongText(text: string, size: number): string[] {
    const sentences = text.split(/(?<=[。！？.!?\n])/);
    const out: string[] = [];
    let buffer = '';
    for (const s of sentences) {
      if ((buffer + s).length > size && buffer) {
        out.push(buffer);
        buffer = s;
      } else {
        buffer += s;
      }
    }
    if (buffer) out.push(buffer);
    // 极端情况：单句超长，按字符硬切
    return out.flatMap((piece) => {
      if (piece.length <= size) return [piece];
      const chunks: string[] = [];
      for (let i = 0; i < piece.length; i += size) chunks.push(piece.slice(i, i + size));
      return chunks;
    });
  }
}

export const chunker = new Chunker();
