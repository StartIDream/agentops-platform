import { Router, type Request, type Response } from 'express';
import { config } from '../config/index.js';
import { outboundTraceparent } from '../observability/otel.js';
import { fail, ok } from '../utils/response.js';

/**
 * 阶段 B 补齐：Prompt 实验室代理路由。
 * 前端统一走 /api/v1/*（与其余接口一致、带 JWT），Python ai-service 暴露的是 /v1/*。
 * 本路由负责：路径映射、裸 JSON → {code,data} 协议包装、traceparent 透传、异常降级。
 * 未启动 ai-service 时返回 502，前端给出明确提示，不影响其余页面。
 */
export const promptProxyRouter = Router();

async function forward(req: Request, res: Response): Promise<void> {
  // originalUrl 形如 /api/v1/prompts/templates?from_id=1，剥掉 /api/v1 前缀后拼到 Python /v1
  const sub = req.originalUrl.replace(/^\/api\/v1/, '');
  const url = `${config.aiServiceUrl}/v1${sub}`;
  let upstream: globalThis.Response;
  try {
    upstream = await fetch(url, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        traceparent: outboundTraceparent(req.headers.traceparent),
      },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body ?? {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    fail(res, 50002, 502, `AI 服务不可用（请先启动 ai-service 或切到 langgraph 引擎）: ${msg}`);
    return;
  }

  const text = await upstream.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!upstream.ok) {
    const detail = (data as { detail?: string } | null)?.detail;
    fail(res, 50003, upstream.status, detail || `AI 服务返回 ${upstream.status}`);
    return;
  }
  ok(res, data);
}

// 正则同时覆盖 /prompts、/prompts/* 与 /experiments、/experiments/*
promptProxyRouter.all(/^\/(prompts|experiments)(\/.*)?$/, forward);
