import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import {
  DatabaseUnavailableError,
  UnauthorizedSessionError,
  isDatabaseConnectionError,
  resolveActiveUserId,
} from '../middleware/userContext.js';

const router = Router();

const SESSION_COOKIE_NAMES = [
  'authjs.session-token',
  '__Secure-authjs.session-token',
  'next-auth.session-token',
  '__Secure-next-auth.session-token',
];

/**
 * Self-serve account deletion (NDPA 2023, GDPR, Google API Limited Use compliance).
 * Deletes the user row in PostgreSQL; ON DELETE CASCADE removes accounts, sessions,
 * work_logs, reminders, integration_connections, subscriptions, and ai_usage_events.
 */
router.delete('/', async (req, res) => {
  try {
    const confirm = typeof req.body?.confirm === 'string' ? req.body.confirm.trim() : '';
    if (confirm !== 'DELETE') {
      return res.status(400).json({
        error: 'Please type DELETE to confirm permanent account deletion.',
      });
    }

    const userId = await resolveActiveUserId(req, { requireSessionInProd: true });

    await db.delete(users).where(eq(users.id, userId));

    const isProd = process.env.NODE_ENV === 'production';
    for (const cookieName of SESSION_COOKIE_NAMES) {
      res.clearCookie(cookieName, {
        path: '/',
        httpOnly: true,
        sameSite: isProd ? 'none' : 'lax',
        secure: isProd,
      });
    }

    return res.json({ deleted: true });
  } catch (err) {
    if (err instanceof UnauthorizedSessionError) {
      return res.status(401).json({ error: err.message, code: 'UNAUTHORIZED' });
    }
    if (err instanceof DatabaseUnavailableError || isDatabaseConnectionError(err)) {
      return res.status(503).json({
        error: 'Database is currently unavailable. Please try again shortly or email usesekh.app@gmail.com.',
      });
    }
    console.error('[DELETE /api/account] Error:', err);
    return res.status(500).json({ error: 'Failed to delete account. Please contact usesekh.app@gmail.com.' });
  }
});

export default router;
