export interface ParsedDocument {
  text: string;
  metadata: Record<string, unknown>;
}

/** 文档解析器：内置处理 TXT/MD/HTML/CSV/JSON，PDF/DOCX 通过可选依赖动态加载 */
export class DocumentParser {
  async parse(buffer: Buffer, filename: string, mimeType?: string): Promise<ParsedDocument> {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    let text = '';

    switch (ext) {
      case 'txt':
      case 'md':
      case 'markdown':
      case 'text':
        text = buffer.toString('utf-8');
        break;
      case 'html':
      case 'htm':
        text = this.parseHtml(buffer.toString('utf-8'));
        break;
      case 'csv':
        text = buffer.toString('utf-8').replace(/,/g, '，');
        break;
      case 'json':
        text = JSON.stringify(JSON.parse(buffer.toString('utf-8')), null, 2);
        break;
      case 'pdf':
        text = await this.parsePdf(buffer);
        break;
      case 'docx':
        text = await this.parseDocx(buffer);
        break;
      default:
        text = buffer.toString('utf-8');
    }

    return {
      text: text
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
      metadata: { filename, mimeType: mimeType ?? ext, extension: ext },
    };
  }

  private parseHtml(html: string): string {
    return html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n');
  }

  private async parsePdf(buffer: Buffer): Promise<string> {
    try {
      const mod = await import('pdf-parse');
      const parsePdf = (mod as { default?: unknown }).default ?? mod;
      const result = await (parsePdf as (b: Buffer) => Promise<{ text: string }>)(buffer);
      return result.text ?? '';
    } catch (err) {
      throw new Error(
        `PDF 解析失败（可选依赖 pdf-parse 不可用）：${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private async parseDocx(buffer: Buffer): Promise<string> {
    try {
      const mod = await import('mammoth');
      const mammoth = (mod as { default?: unknown }).default ?? mod;
      const result = await (
        mammoth as { extractRawText: (o: { buffer: Buffer }) => Promise<{ value: string }> }
      ).extractRawText({ buffer });
      return result.value ?? '';
    } catch (err) {
      throw new Error(
        `DOCX 解析失败（可选依赖 mammoth 不可用）：${err instanceof Error ? err.message : err}`,
      );
    }
  }

  supportedExtensions(): string[] {
    return ['txt', 'md', 'markdown', 'html', 'htm', 'csv', 'json', 'pdf', 'docx'];
  }
}

export const documentParser = new DocumentParser();
