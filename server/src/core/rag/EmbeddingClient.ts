import { config } from '../../config/index.js';

/** 简易中文/英文分词：中文单字 + bigram，英文单词 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const normalized = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, ' ');
  for (const seg of normalized.split(' ')) {
    if (!seg) continue;
    if (/^[\x00-\x7f]+$/.test(seg)) {
      tokens.push(seg);
    } else {
      const chars = Array.from(seg);
      tokens.push(...chars);
      for (let i = 0; i < chars.length - 1; i++) tokens.push(chars[i] + chars[i + 1]);
    }
  }
  return tokens;
}

/** 同义词扩展表：让 Mock 向量对「改写/同义」有一定召回能力（真实 embedding 无需此表） */
const SYNONYMS: Record<string, string[]> = {
  订单: ['order', '下单', '购买', '购物'],
  退款: ['退货', '退钱', '退回', 'refund'],
  发货: ['寄出', '运送', '物流', 'shipped'],
  快递: ['物流', '运单', '配送', 'shipping'],
  发票: ['票据', '开票', 'invoice'],
  价格: ['多少钱', '费用', '售价', 'price'],
  保修: ['质保', '维修', '售后', 'warranty'],
  会员: ['vip', '等级', '权益'],
};

function expandSynonyms(tokens: string[]): string[] {
  const expanded = [...tokens];
  for (const t of tokens) {
    for (const [key, list] of Object.entries(SYNONYMS)) {
      if (key.includes(t) || t.includes(key)) expanded.push(key, ...list);
    }
  }
  return expanded;
}

/** FNV-1a 32bit hash */
function hash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normalize(vec: number[]): number[] {
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

/** 确定性「哈希嵌入」：signed hashing trick，共享 token 越多余弦越接近 */
export function mockEmbedding(text: string, dimensions = config.embeddingDimensions): number[] {
  const vec = new Array<number>(dimensions).fill(0);
  const counts = new Map<string, number>();
  for (const token of expandSynonyms(tokenize(text))) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  for (const [token, count] of counts) {
    const h = hash(token);
    const idx = h % dimensions;
    const sign = (h >>> 16) & 1 ? 1 : -1;
    vec[idx] += sign * (1 + Math.log(count));
  }
  return normalize(vec);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // 向量已归一化，点积即余弦
}

class EmbeddingClient {
  /** 批量嵌入；真实模式调用 OpenAI 兼容 API，失败自动降级为 Mock */
  async embed(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    if (config.useMockEmbedding) return texts.map((t) => mockEmbedding(t));

    try {
      const res = await fetch(`${config.embeddingBaseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({ model: config.embeddingModel, input: texts }),
      });
      if (!res.ok) throw new Error(`embedding API ${res.status}`);
      const body = (await res.json()) as { data: Array<{ embedding: number[]; index: number }> };
      const out = new Array<number[]>(texts.length);
      for (const item of body.data) out[item.index] = normalize(item.embedding);
      return out.map((v, i) => v ?? mockEmbedding(texts[i]));
    } catch (err) {
      console.warn(
        '[embedding] API 失败，降级为本地哈希嵌入:',
        err instanceof Error ? err.message : err,
      );
      return texts.map((t) => mockEmbedding(t));
    }
  }

  async embedOne(text: string): Promise<number[]> {
    return (await this.embed([text]))[0];
  }

  get mode(): 'api' | 'mock' {
    return config.useMockEmbedding ? 'mock' : 'api';
  }
}

export const embeddingClient = new EmbeddingClient();
