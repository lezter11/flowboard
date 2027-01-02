import { z } from 'zod';

/** At most this many boards or projects in one "anything new?" check. */
export const MAX_CHANGE_CHECK_IDS = 25;

const idList = z.string().max(4000).optional()
  .transform((value) => [...new Set((value ?? '').split(',').filter(Boolean))])
  .pipe(z.array(z.string().regex(/^[A-Za-z0-9_-]{1,200}$/)).max(MAX_CHANGE_CHECK_IDS));

/** Long lists that only some screens show. Their tokens cost more, so a screen asks for the one it needs. */
export const CHANGE_FEEDS = ['tasks', 'activity'] as const;
export type ChangeFeed = typeof CHANGE_FEEDS[number];
const feedList = z.string().max(40).optional()
  .transform((value) => [...new Set((value ?? '').split(',').filter(Boolean))])
  .pipe(z.array(z.enum(CHANGE_FEEDS)));

/** GET /api/v1/changes?boards=a,b&projects=p&feeds=tasks. Browser sessions only. */
export const changeCheckQuerySchema = z.object({ boards: idList, projects: idList, feeds: feedList }).strict();

/** An opaque value that moves whenever the matching answer could differ. Compare for equality only. */
const token = z.string().min(1).max(128);

export const changeCheckSchema = z.object({
  /** GET /session: profile, projects, roles, limits, remembered place. */
  session: token,
  /** GET /notifications. */
  notifications: token,
  /** GET /me/pinned-boards. */
  pins: token,
  /** GET /boards/:id, per requested board. null: missing or not readable, never which. */
  boards: z.record(z.string(), token.nullable()),
  /** GET /projects/:id/boards, per requested project. null: missing or not readable, never which. */
  projectBoards: z.record(z.string(), token.nullable()),
  /** GET /me/tasks?scope=work, for every filter. The caller adds today's date. Only when asked for. */
  tasks: token.optional(),
  /** The project and workspace activity this person may see. Only when asked for. */
  activity: token.optional(),
}).strict();

export const changeCheckResponseSchema = z.object({ data: changeCheckSchema }).strict();
export type ChangeCheck = z.infer<typeof changeCheckSchema>;
