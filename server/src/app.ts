import express from 'express';
import cors from 'cors';
import { authMiddleware } from './middleware/auth.js';
import { authRouter } from './routes/auth.js';
import { agentsRouter } from './routes/agents.js';
import { conversationsRouter } from './routes/conversations.js';
import { tracesRouter } from './routes/traces.js';
import { toolsRouter } from './routes/tools.js';
import { mcpRouter } from './routes/mcp.js';
import { reviewRouter } from './routes/review.js';
import { ragRouter } from './routes/rag.js';
import { evalRouter } from './routes/eval.js';
import { guardrailRouter } from './routes/guardrail.js';
import { promptProxyRouter } from './routes/promptProxy.js';
import { ApiError } from './types/index.js';
import { fail, ok } from './utils/response.js';
import { config } from './config/index.js';
import { renderMetrics } from './observability/metrics.js';

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', (_req, res) => {
    ok(res, {
      status: 'ok',
      timestamp: new Date().toISOString(),
      engine: config.agentEngine,
      aiServiceUrl: config.agentEngine === 'langgraph' ? config.aiServiceUrl : undefined,
    });
  });

  // 阶段 D：Prometheus 抓取端点。放在鉴权之前，供 Collector/Prometheus 无凭证抓取；
  // 仅暴露聚合统计，不含原始对话内容。tenant 查询参数隔离租户，默认 demo。
  app.get('/metrics', (req, res) => {
    const tenant = typeof req.query.tenant === 'string' ? req.query.tenant : 'demo';
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(renderMetrics(tenant));
  });

  // 认证中间件必须先于 authRouter：/me 等身份接口同样需要有效凭证，
  // 登录/注册由中间件内的 PUBLIC_PATHS 白名单放行。
  app.use(authMiddleware);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/agents', agentsRouter);
  app.use('/api/v1/conversations', conversationsRouter);
  app.use('/api/v1/traces', tracesRouter);
  app.use('/api/v1/tools', toolsRouter);
  app.use('/api/v1/mcp', mcpRouter);
  app.use('/api/v1/review', reviewRouter);
  app.use('/api/v1/rag', ragRouter);
  app.use('/api/v1/eval', evalRouter);
  app.use('/api/v1/guardrail', guardrailRouter);
  // 阶段 B 补齐：Prompt 实验室 / A-B 实验代理到 Python ai-service
  app.use('/api/v1', promptProxyRouter);

  app.use((_req, res) => fail(res, 40002, 404, '接口不存在'));

  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (err instanceof ApiError) return fail(res, err.code, err.httpStatus, err.message);
      console.error('[error]', err);
      fail(res, 50001, 500, '服务内部错误');
    },
  );

  return app;
}
