import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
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

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (PUBLIC_PATHS.includes(req.path)) return next();

  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    fail(res, 40101, 401, '未认证：缺少 Bearer Token');
    return;
  }

  try {
    const payload = jwt.verify(header.slice(7), config.jwtSecret) as AuthedUser;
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
