import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
dotenv.config({ path: path.join(rootDir, '.env') });

function intEnv(name: string, fallback: number): number {
  const v = process.env[name];
  return v ? parseInt(v, 10) : fallback;
}

/** 生产环境禁止沿用开发默认密钥；本地开发、测试和 GitHub Pages 演示不受影响。 */
function validateProductionConfig(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const secret = process.env.JWT_SECRET;
  if (!secret || secret === 'dev-secret-change-me' || secret.length < 16) {
    throw new Error('生产环境必须注入长度至少 16 位的 JWT_SECRET，禁止使用开发默认值');
  }
}
validateProductionConfig();

export const config = {
  port: intEnv('PORT', 3000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  dbPath: process.env.DB_PATH
    ? path.resolve(rootDir, process.env.DB_PATH)
    : path.join(rootDir, 'data', 'agent.db'),
  schemaPath: path.join(__dirname, '../db/schema.sql'),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '2h',
  openaiApiKey: process.env.OPENAI_API_KEY ?? '',
  openaiBaseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  defaultModel: process.env.DEFAULT_MODEL ?? 'gpt-4o-mini',
  maxReactSteps: intEnv('MAX_REACT_STEPS', 8),
  toolTimeoutMs: intEnv('TOOL_TIMEOUT_MS', 10000),

  // 阶段 B 双引擎：node = 自研 AgentRuntime；langgraph = 转发到 Python ai-service
  agentEngine: process.env.AGENT_ENGINE === 'langgraph' ? 'langgraph' : 'node',
  aiServiceUrl: process.env.AI_SERVICE_URL ?? 'http://127.0.0.1:8000',

  // 阶段 D 可观测：未配置 OTLP endpoint 时 OTel 全部 no-op
  otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '',
  otelServiceName: process.env.OTEL_SERVICE_NAME ?? 'agentops-node',

  // RAG / 检索
  embeddingModel: process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
  embeddingDimensions: intEnv('EMBEDDING_DIMENSIONS', 256),
  embeddingBaseUrl:
    process.env.EMBEDDING_BASE_URL ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  ragTopK: intEnv('RAG_TOP_K', 5),
  ragSimilarityThreshold: parseFloat(process.env.RAG_SIMILARITY_THRESHOLD ?? '0.65'),
  ragMinVectorScore: parseFloat(process.env.RAG_MIN_VECTOR_SCORE ?? '0.15'),
  rerankEnabled: (process.env.RERANK_ENABLED ?? 'true') !== 'false',
  get useMockLLM() {
    return !this.openaiApiKey;
  },
  get useMockEmbedding() {
    return !this.openaiApiKey;
  },
};
