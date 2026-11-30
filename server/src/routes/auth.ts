import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { db } from '../db/client.js';
import { config } from '../config/index.js';
import { ok, fail } from '../utils/response.js';

export const authRouter = Router();

const registerSchema = z.object({
  username: z.string().min(2).max(50),
  password: z.string().min(6).max(100),
  displayName: z.string().optional(),
});

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

authRouter.post('/register', (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误：' + parsed.error.issues[0].message);

  const { username, password, displayName } = parsed.data;
  const exists = db.prepare('SELECT id FROM users WHERE tenant_id = ? AND username = ?').get('demo', username);
  if (exists) return fail(res, 40901, 409, '用户名已存在');

  const id = `u_${Date.now().toString(36)}`;
  const hash = bcrypt.hashSync(password, 10);
  db.prepare(`INSERT INTO users (id, tenant_id, username, display_name, password_hash, role, created_at)
    VALUES (?, 'demo', ?, ?, ?, 'agent', datetime('now'))`)
    .run(id, username, displayName ?? username, hash);

  ok(res, { id, username, displayName: displayName ?? username });
});

authRouter.post('/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return fail(res, 40001, 400, '参数错误');

  const { username, password } = parsed.data;
  const user = db.prepare('SELECT * FROM users WHERE tenant_id = ? AND username = ?')
    .get('demo', username) as { id: string; username: string; password_hash: string; role: string; tenant_id: string } | undefined;
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return fail(res, 40101, 401, '用户名或密码错误');
  }

  const payload = { id: user.id, tenantId: user.tenant_id, username: user.username, role: user.role };
  const accessToken = jwt.sign(payload, config.jwtSecret, { expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'] });
  db.prepare('UPDATE users SET last_login_at = datetime(\'now\') WHERE id = ?').run(user.id);

  ok(res, { accessToken, expiresIn: 7200, user: payload });
});

authRouter.get('/me', (req, res) => {
  ok(res, req.user);
});
