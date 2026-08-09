import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { env } from '../../shared/config/env.js';

export const requireAdmin: RequestHandler = (req, res, next) => {
  const supplied = req.header('x-api-key') ?? '';
  const expected = env.ADMIN_API_KEY;
  const valid = supplied.length === expected.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  if (!valid) { res.status(401).json({ error: 'unauthorized' }); return; }
  next();
};
