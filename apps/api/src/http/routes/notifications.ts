import { notificationPage, notificationResult } from '../../adapters/notifications.ts';
import { pageAuth } from '../middleware/page.ts';
import { Hono } from 'hono';
import { notificationQuerySchema, parseOrThrow } from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import {
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} from '../../adapters/notifications.ts';
import { HttpError } from '../errors.ts';
import { authMiddleware } from '../middleware/auth.ts';

export const notificationsRoutes = new Hono();

// Health check
notificationsRoutes.get('/notifications/health', (c) => c.json({ data: { status: 'ok' } }));

// 1. GET /notifications: Inbox list with pagination and unread filter (NTF-01, NTF-02)
notificationsRoutes.get('/notifications', pageAuth(c => notificationPage(parseOrThrow(notificationQuerySchema,c.req.query()))), async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const {limit, cursor, unreadOnly} = parseOrThrow(notificationQuerySchema, c.req.query());

  const pool = getPool();
  const page = c.get("snapshot");
  const result = page ? notificationResult(page as Parameters<typeof notificationResult>[0], actor.id, {limit, cursor, unreadOnly}) : await listNotifications(pool, actor.id, { limit, cursor, unreadOnly });

  return c.json({
    data: result.data,
    nextCursor: result.nextCursor,
  });
});

// 2. PATCH /notifications/:id/read: Mark individual notification read (NTF-02)
notificationsRoutes.patch('/notifications/:id/read', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const notificationId = c.req.param('id');
  const pool = getPool();
  const notification = await markNotificationRead(pool, notificationId, actor.id);

  return c.json({
    data: notification,
  });
});

// 3. POST /notifications/mark-all-read: Batch mark all unread notifications as read (NTF-02)
notificationsRoutes.post('/notifications/mark-all-read', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const pool = getPool();
  const result = await markAllNotificationsRead(pool, actor.id);

  return c.json({
    data: {
      success: true,
      count: result.count,
    },
  });
});

