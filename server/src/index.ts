// 阶段 D：OTel 自动插桩必须在 express/http 等业务模块被加载前启动。
// ESM 静态 import 会先于任何语句执行，因此这里用顶层 await + 动态 import 保证顺序。
import { startOtel, shutdownOtel } from './observability/otel.js';

await startOtel();

const [{ config }, { initDb }, { createApp }, { bm25Index }] = await Promise.all([
  import('./config/index.js'),
  import('./db/client.js'),
  import('./app.js'),
  import('./core/rag/BM25Index.js'),
]);

initDb();
bm25Index.rebuild();

const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`[server] AgentOps API running at http://localhost:${config.port}`);
  console.log(`[server] LLM mode: ${config.useMockLLM ? 'MOCK (no API key)' : 'REAL'}`);
  console.log(
    `[server] Embedding mode: ${config.useMockEmbedding ? 'MOCK (local hash)' : config.embeddingModel}`,
  );
});

async function shutdown() {
  server.close(async () => {
    await shutdownOtel();
    process.exit(0);
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
