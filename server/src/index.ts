import { config } from './config/index.js';
import { initDb } from './db/client.js';
import { createApp } from './app.js';
import { bm25Index } from './core/rag/BM25Index.js';

initDb();
bm25Index.rebuild();

const app = createApp();
app.listen(config.port, () => {
  console.log(`[server] AgentOps API running at http://localhost:${config.port}`);
  console.log(`[server] LLM mode: ${config.useMockLLM ? 'MOCK (no API key)' : 'REAL'}`);
  console.log(
    `[server] Embedding mode: ${config.useMockEmbedding ? 'MOCK (local hash)' : config.embeddingModel}`,
  );
});
