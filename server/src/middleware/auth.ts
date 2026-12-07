import { createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { governanceRepository } from '../db/repositories/GovernanceRepository.js';
import { ApiError, type AuthedUser } from '../types/index.js';
import { fail } from '../utils/response.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthedUser;
    }
  }
}

const PUBLIC_PATHS = ['/health', '/api/v1/auth/login', '/api/v1/auth/register'];

interface ActiveApiKey {
  id: string;
  tenant_id: string;
  user_id: string | null;
  name: string;
  role?: string | null;
  scopes?: string | null;
  expires_at?: string | null;
  revoked?: number;
}

/** API Key 以 SHA-256 摘要落库，Bearer 中的明文只在进程内短暂存在。 */
function authenticateApiKey(rawKey: string): AuthedUser | null {
  const keyHash = createHash('sha256').update(rawKey).digest('hex');
  const key = governanceRepository.findActiveApiKeyByHash(keyHash) as ActiveApiKey | undefined;
  if (!key) return null;

  // 过期判断作为数据库查询之外的二次防线，便于兼容 expires_at 的不同时间格式。
  if (key.expires_at) {
    const expiresAt = Date.parse(key.expires_at);
    if (!Number.isNaN(expiresAt) && expiresAt <= Date.now()) return null;
  }

  governanceRepository.touchApiKey(key.id);
  return {
    id: key.user_id ?? key.id,
    tenantId: key.tenant_id,
    username: key.name,
    role: key.role ?? 'api_key',
  };
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (PUBLIC_PATHS.includes(req.path)) return next();

  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    fail(res, 40101, 401, '未认证：缺少 Bearer Token');
    return;
  }

  const token = header.slice(7).trim();
  if (token.startsWith('ak_')) {
    const user = authenticateApiKey(token);
    if (!user) {
      fail(res, 40102, 401, 'API Key 无效、已撤销或已过期');
      return;
    }
    req.user = user;
    next();
    return;
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret) as AuthedUser;
    req.user = payload;
    next();
  } catch {
    fail(res, 40102, 401, '凭证无效或已过期');
  }
}

export function requireTenant(req: Request): string {
  if (!req.user) throw new ApiError(40101, 401, '未认证');
  return req.user.tenantId;
}
