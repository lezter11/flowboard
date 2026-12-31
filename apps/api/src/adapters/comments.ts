import { accessSql } from './changes.ts';
import { historicalSql, historicalPeople } from './rbac.ts';
import { namesForTarget } from './card-reader.ts';
import { computeNameSuffixes } from '../services/person-suffix.ts';
import { visibleRecipient } from './notifications.ts';
import { changed } from '../services/live.ts';
import crypto from 'node:crypto';
import type pg from 'pg';
import {
  type Comment,
  type MentionSpan,
  type PersonDisplay,
  type PostCommentInput,
  type EditCommentInput,
  postCommentInputSchema,
  editCommentInputSchema,
  parseOrThrow,
} from '@flowboard/contracts';
import { HttpError, validationError } from '../http/errors.ts';
import { getPool } from './postgres.ts';
import {
  resolveProjectRole,
  acquireWriteGrantLock,
  acquireWritableProjectContextLock,
  getEligibleMentionees,
  getHistoricalPersonDisplay,
  getHistoricalPersonDisplays,
} from './rbac.ts';
import { redactCommentCopies, redactEditedCommentCopies } from '../services/comment-retention.ts';
import { recordActivity, type ActivitySource } from './activity.ts';
import { isCursorTimestamp, isCursorText } from '../services/cursor-timestamp.ts';

export interface ListCardCommentsOptions {
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface ListCardCommentsResult {
  data: Comment[];
  nextCursor: string | null;
}

interface CommentCursor {
  v: 2;
  actorId: string;
  cardId: string;
  createdAt: string;
  id: string;
}

function encodeCommentCursor(cursor: CommentCursor): string {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeCommentCursor(value: string, cardId: string, actorId: string): CommentCursor {
  try {
    if(value.length>4096) throw new Error('oversized comment cursor');
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
    const parsed = JSON.parse(atob(base64)) as Partial<CommentCursor>;
    if (
      parsed.v !== 2 ||
      parsed.actorId !== actorId ||
      parsed.cardId !== cardId ||
      !isCursorTimestamp(parsed.createdAt) ||
      !isCursorText(parsed.id)
    ) {
      throw new Error('invalid comment cursor');
    }
    return parsed as CommentCursor;
  } catch {
    throw HttpError.conflict('STALE_CURSOR', 'Comment cursor is invalid or belongs to another card.');
  }
}

/**
 * Lists chronological comments for a card.
 * Verifies that the actor has project and board access (returns a private 404
 * for outsiders and project members without this board's grant).
 * If card is trashed or purged, normal readers cannot access it (404 NOT_FOUND).
 * Redacts deleted comment bodies and hides mentions for tombstones.
 * Includes author PersonDisplay for each comment.
 */
export async function listCardComments(
  clientOrPool: pg.Pool | pg.ClientBase,
  cardId: string,
  actorId: string,
  options?: ListCardCommentsOptions,
): Promise<ListCardCommentsResult> {
  const pool = clientOrPool ?? getPool();
  const context = await pool.query(
    `SELECT c.project_id FROM (SELECT $2::text id) viewer CROSS JOIN LATERAL (
      ${accessSql} SELECT c.project_id FROM cards c JOIN readable b ON b.id=c.board_id AND b.project_id=c.project_id
      WHERE c.id=$1 AND c.state NOT IN ('trashed','purged')
    ) c`,[cardId,actorId]);
  if (!context.rows[0]) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  const page = commentPage(cardId,actorId,options);
  const result = await pool.query(`SELECT payload.* FROM (SELECT $1::text id) viewer CROSS JOIN LATERAL (
    ${accessSql} SELECT ${page.select} FROM cards target JOIN readable b ON b.id=target.board_id AND b.project_id=target.project_id
    WHERE target.id=$2 AND $3::text IS NULL AND $4::text IS NULL AND $5::text IS NULL AND target.state NOT IN ('trashed','purged')
  ) payload`,[actorId,cardId,null,null,null,...page.values]);
  if (!result.rows[0]) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  return commentResult(result.rows[0],cardId,actorId,options);
}

export function commentPage(cardId: string, actorId: string, options?: ListCardCommentsOptions) {
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const cursor = options?.cursor ? decodeCommentCursor(options.cursor, cardId, actorId) : undefined;
  return {
    values: [cursor?.createdAt ?? null, cursor?.id ?? null, limit+1],
    select: `(WITH page AS (SELECT id, workspace_id, project_id, card_id, author_id, body, version, deleted_at, created_at, updated_at,
       to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
     FROM comments
     WHERE card_id = target.id
       AND ($6::timestamptz IS NULL OR (created_at, id) > ($6::timestamptz, $7::text))
     ORDER BY created_at ASC, id ASC
     LIMIT $8)
    SELECT json_build_object(
      'items',ARRAY(SELECT row_to_json(item) FROM page item ORDER BY created_at,id),
      'mentions',ARRAY(SELECT row_to_json(span) FROM (SELECT comment_id, user_id, start_offset, end_offset
     FROM comment_mentions
     WHERE comment_id = ANY(ARRAY(SELECT id FROM page))
     ORDER BY start_offset ASC) span),
      'authors',ARRAY(SELECT row_to_json(person) FROM (${historicalSql.replaceAll('$1','target.project_id')
        .replace('$2','ARRAY(SELECT author_id FROM page)')}) person),
      'names',${namesForTarget})) AS feed`
  };
}

export function commentResult(result: {feed: {
  items: {
    id: string;
    workspace_id: string;
    project_id: string;
    card_id: string;
    author_id: string;
    body: string;
    version: number;
    deleted_at: Date | null;
    created_at: Date;
    updated_at: Date;
    cursor_time: string;
  }[];
  mentions: {
    comment_id: string;
    user_id: string;
    start_offset: number;
    end_offset: number;
  }[];
  authors: Parameters<typeof historicalPeople>[0];
  names: Parameters<typeof computeNameSuffixes>[0];
}},cardId:string,actorId:string,options?:ListCardCommentsOptions):ListCardCommentsResult {
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const rawRows = result.feed.items;
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && lastRow
    ? encodeCommentCursor({ v: 2, actorId, cardId, createdAt: lastRow.cursor_time, id: lastRow.id })
    : null;

  if (pageRows.length === 0) {
    return { data: [], nextCursor: null };
  }

  const mentionsByCommentId = new Map<string, MentionSpan[]>();
  for (const m of result.feed.mentions) {
    const list = mentionsByCommentId.get(m.comment_id) ?? [];
    list.push({
      userId: m.user_id,
      start: m.start_offset,
      end: m.end_offset,
    });
    mentionsByCommentId.set(m.comment_id, list);
  }

  // 5. Batch-load author PersonDisplay identities
  const authorsMap = historicalPeople(result.feed.authors, computeNameSuffixes(result.feed.names));

  // 6. Map to Comment contracts with tombstone handling
  const comments: Comment[] = pageRows.map((row) => {
    const isDeleted = row.deleted_at !== null;
    const author = authorsMap.get(row.author_id);

    return {
      id: row.id,
      projectId: row.project_id,
      cardId: row.card_id,
      authorId: row.author_id,
      body: isDeleted ? '[Comment deleted]' : row.body,
      mentions: isDeleted ? [] : (mentionsByCommentId.get(row.id) ?? []),
      version: row.version,
      deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      author: author ?? undefined,
    };
  });

  return {
    data: comments,
    nextCursor,
  };
}

/**
 * Validates mention spans and project membership eligibility.
 * - Ensures spans are within UTF-16 bounds of the body.
 * - Ensures mentioned users are active readers in the project.
 */
async function validateMentions(
  client: pg.ClientBase,
  projectId: string,
  boardId: string,
  body: string,
  mentions: MentionSpan[],
  historicalTokens: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): Promise<void> {
  if (mentions.length === 0) return;

  // Eligibility is checked before token text so inaccessible and nonexistent IDs have
  // the same private error; names from other projects never enter the response.
  const eligible = await getEligibleMentionees(client, projectId, undefined, boardId, mentions.map((mention) => mention.userId));
  const people = new Map(eligible.map((person) => [person.id, person]));
  for (const mention of mentions) {
    const person = people.get(mention.userId);
    if (!person) {
      throw validationError('A mentioned user cannot be mentioned on this card.', {
        issues: [{ path: 'mentions', message: 'Mentioned user cannot access this board' }],
      });
    }
    const token = body.slice(mention.start, mention.end);
    const suffix = person.nameSuffix && person.nameSuffix > 1 ? ` (${person.nameSuffix})` : '';
    const selected = `@${person.displayName}${suffix}`;
    const before = Array.from(body.slice(0, mention.start)).at(-1);
    const after = Array.from(body.slice(mention.end))[0];
    const word = /[\p{L}\p{N}\p{M}_]/u;
    if ((!historicalTokens.get(mention.userId)?.has(token) && token.toLowerCase() !== selected.toLowerCase()) ||
        !token.startsWith('@') || token.length < 2 ||
        (before && word.test(before)) || (after && word.test(after))) {
      throw validationError('Mention text must match a selected person.', {
        issues: [{ path: 'mentions', message: 'Mention span must contain the complete selected @name token' }],
      });
    }
  }
}

/**
 * Posts a new comment on an active card.
 * - Requires owner, manager, or member role via acquireWriteGrantLock (viewers receive 403).
 * - Verifies card is active (rejects trashed/purged cards).
 * - Validates body (1-10,000 characters) and UTF-16 non-overlapping mention spans.
 * - Enforces mention privacy: mentioned users must be active project members.
 * - Inserts comment and mention records.
 * - Generates in-app notifications for mentioned users (except actor self-mentions).
 * - Writes activity_log and outbox entries atomically.
 * - Increments board snapshot_version.
 */
export async function postComment(
  client: pg.ClientBase,
  cardId: string,
  input: { body: string; mentions?: MentionSpan[] | undefined },
  actorId: string,
  source?: ActivitySource,
): Promise<Comment> {
  const validated = parseOrThrow(postCommentInputSchema, input);

  // 1. Fetch card details with row lock
  const cardRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    board_id: string;
    state: string;
  }>(
    `SELECT id, workspace_id, project_id, board_id, state
     FROM cards
     WHERE id = $1
     FOR SHARE`,
    [cardId],
  );

  if (cardRes.rows.length === 0 || !cardRes.rows[0]) {
    throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }

  const card = cardRes.rows[0];

  // Card active state check (COM-06, DEL-08)
  if (card.state === 'trashed') {
    throw HttpError.badRequest('CARD_IS_TRASHED', 'Cannot comment on a trashed card.');
  }
  if (card.state === 'purged') {
    throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }

  // 2. Authorization check with write grant lock (manager/member/owner allowed; viewers 403)
  await acquireWriteGrantLock(client, card.project_id, actorId, 'member', card.board_id);
  await acquireWritableProjectContextLock(client, card.project_id, card.board_id);

  // 3. Mentions validation
  const mentions = validated.mentions ?? [];
  await validateMentions(client, card.project_id, card.board_id, validated.body, mentions);

  // 5. Insert comment row
  const commentId = 'cmt_' + crypto.randomUUID();
  const now = new Date();
  const nowIso = now.toISOString();

  const insertCommentRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    card_id: string;
    author_id: string;
    body: string;
    version: number;
    deleted_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `INSERT INTO comments (
       id, workspace_id, project_id, card_id, author_id, body, version, deleted_at, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, 1, NULL, $7, $7)
     RETURNING id, workspace_id, project_id, card_id, author_id, body, version, deleted_at, created_at, updated_at`,
    [commentId, card.workspace_id, card.project_id, card.id, actorId, validated.body, nowIso],
  );

  const commentRow = insertCommentRes.rows[0]!;

  // 6. Insert comment mentions
  for (const m of mentions) {
    const mentionId = 'men_' + crypto.randomUUID();
    await client.query(
      `INSERT INTO comment_mentions (
         id, comment_id, user_id, start_offset, end_offset, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [mentionId, commentId, m.userId, m.start, m.end, nowIso],
    );
  }

  // 7. Insert in-app notifications for mentioned users (deduped, excluding self-mentions)
  const uniqueMentionees = Array.from(new Set(mentions.map((m) => m.userId))).filter(
    (uid) => uid !== actorId,
  );

  for (const targetUserId of uniqueMentionees) {
    const notifId = 'not_' + crypto.randomUUID();
    const notifBody =
      validated.body.length > 200 ? validated.body.slice(0, 197) + '...' : validated.body;
    const notifLink = `/projects/${card.project_id}/boards/${card.board_id}?cardId=${card.id}`;

    const alert = await client.query<{ recipient: string[] }>(
      `INSERT INTO notifications AS n (
         id, workspace_id, project_id, user_id, type, title, body, link, read, created_at, card_id, comment_id
       ) VALUES ($1, $2, $3, $4, 'mention', (SELECT display_name FROM users WHERE id = $5) || ' mentioned you on a card', $6, $7, FALSE, $8, $9, $10) RETURNING ${visibleRecipient()}`,
      [notifId, card.workspace_id, card.project_id, targetUserId, actorId, notifBody, notifLink, nowIso, card.id, commentId],
    );
    if (alert.rows[0]?.recipient) changed('notifySessions', ...alert.rows[0].recipient);
  }

  // 8. Atomic activity_log commit
  await recordActivity(client, {
    workspaceId: card.workspace_id,
    projectId: card.project_id,
    boardId: card.board_id,
    cardId: card.id,
    actorId,
    action: 'comment_created',
    source,
    safeChanges: { commentId, mentionsCount: mentions.length },
    createdAt: nowIso,
  });

  // 9. Atomic outbox event commit
  const outboxId = 'out_' + crypto.randomUUID();
  await client.query(
    `INSERT INTO outbox (
       id, workspace_id, project_id, event_type, payload, status, retry_count, next_retry_at, created_at
     ) VALUES ($1, $2, $3, 'comment.created', $4, 'pending', 0, $5, $5)`,
    [
      outboxId,
      card.workspace_id,
      card.project_id,
      JSON.stringify({
        commentId,
        cardId: card.id,
        authorId: actorId,
        mentions: uniqueMentionees,
      }),
      nowIso,
    ],
  );

  // 10. Increment board snapshot_version
  await client.query(
    `UPDATE boards
     SET snapshot_version = snapshot_version + 1, updated_at = $1
     WHERE id = $2`,
    [nowIso, card.board_id],
  );

  // 11. Build author display
  const authorDisplay = await getHistoricalPersonDisplay(client, card.project_id, actorId);

  return {
    id: commentRow.id,
    projectId: commentRow.project_id,
    cardId: commentRow.card_id,
    authorId: commentRow.author_id,
    body: commentRow.body,
    mentions,
    version: commentRow.version,
    deletedAt: null,
    createdAt: new Date(commentRow.created_at).toISOString(),
    updatedAt: new Date(commentRow.updated_at).toISOString(),
    author: authorDisplay ?? undefined,
  };
}

/** All entry points take board → card SHARE → comment UPDATE before changing source text. */
async function lockWritableCommentContext(client: pg.ClientBase, commentId: string, actorId: string): Promise<void> {
  const scope = await client.query<{ project_id: string; board_id: string; card_id: string }>(
    `SELECT c.project_id,cd.board_id,c.card_id FROM comments c JOIN cards cd ON cd.id=c.card_id
     WHERE c.id=$1`, [commentId],
  );
  if (!scope.rows[0]) throw HttpError.notFound('Comment not found.', 'NOT_FOUND');
  const row = scope.rows[0];
  await acquireWriteGrantLock(client,row.project_id,actorId,'member',row.board_id);
  await acquireWritableProjectContextLock(client,row.project_id,row.board_id);
  await client.query('SELECT id FROM cards WHERE id=$1 AND project_id=$2 AND board_id=$3 FOR SHARE',
    [row.card_id,row.project_id,row.board_id]);
}

/**
 * Edits an existing comment.
 * - Author only: non-author members or managers receive 403 FORBIDDEN.
 * - OCC check: expectedVersion must match current version (409 STALE_VERSION on mismatch).
 * - Re-validates mentions and updates comment_mentions table.
 * - Does NOT send new mention notifications on edit.
 * - Increments comment version and board snapshot_version.
 */
export async function editComment(
  client: pg.ClientBase,
  commentId: string,
  input: EditCommentInput,
  actorId: string,
): Promise<Comment> {
  const validated = parseOrThrow(editCommentInputSchema, input);
  await lockWritableCommentContext(client,commentId,actorId);

  // 1. Fetch comment and card details with row lock
  const commentRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    card_id: string;
    author_id: string;
    body: string;
    version: number;
    deleted_at: Date | null;
    created_at: Date;
    updated_at: Date;
    card_state: string;
    board_id: string;
  }>(
    `SELECT c.id, c.workspace_id, c.project_id, c.card_id, c.author_id, c.body, c.version,
            c.deleted_at, c.created_at, c.updated_at, cd.state AS card_state, cd.board_id
     FROM comments c
     JOIN cards cd ON c.card_id = cd.id
     WHERE c.id = $1
     FOR UPDATE OF c`,
    [commentId],
  );

  if (commentRes.rows.length === 0 || !commentRes.rows[0]) {
    throw HttpError.notFound('Comment not found.', 'NOT_FOUND');
  }

  const comment = commentRes.rows[0];

  // Deleted comments cannot be edited
  if (comment.deleted_at !== null) {
    throw HttpError.badRequest('COMMENT_DELETED', 'Cannot edit a deleted comment.');
  }

  // Card active state check (COM-06, DEL-08)
  if (comment.card_state === 'trashed') {
    throw HttpError.badRequest('CARD_IS_TRASHED', 'Cannot edit comment on a trashed card.');
  }
  if (comment.card_state === 'purged') {
    throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }

  // 2. Author only check (COM-04: moderators can delete, not edit someone else's comment)
  if (actorId !== comment.author_id) {
    throw HttpError.forbidden('Only the author can edit this comment.', 'FORBIDDEN');
  }

  // Verify author still has write access to the project
  await acquireWriteGrantLock(client, comment.project_id, actorId, 'member', comment.board_id);
  await acquireWritableProjectContextLock(client, comment.project_id, comment.board_id);

  // 3. OCC check
  if (comment.version !== validated.expectedVersion) {
    throw HttpError.conflict('STALE_VERSION', 'Comment has been modified concurrently.');
  }

  // 4. Mentions re-validation if provided
  const mentions = validated.mentions ?? [];
  // Only persisted spans prove an old display name belonged to this recipient. A caller
  // cannot invent arbitrary historical names, and current board eligibility still applies.
  const previous = await client.query<{ user_id: string; start_offset: number; end_offset: number }>(
    'SELECT user_id, start_offset, end_offset FROM comment_mentions WHERE comment_id = $1', [commentId],
  );
  const historicalTokens = new Map<string, Set<string>>();
  for (const span of previous.rows) {
    const tokens = historicalTokens.get(span.user_id) ?? new Set<string>();
    tokens.add(comment.body.slice(span.start_offset, span.end_offset));
    historicalTokens.set(span.user_id, tokens);
  }
  await validateMentions(client, comment.project_id, comment.board_id, validated.body, mentions, historicalTokens);

  const now = new Date();
  const nowIso = now.toISOString();

  // 5. Update comment body and version
  const updateRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    card_id: string;
    author_id: string;
    body: string;
    version: number;
    deleted_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `UPDATE comments
     SET body = $1, version = version + 1, updated_at = $2
     WHERE id = $3
     RETURNING id, workspace_id, project_id, card_id, author_id, body, version, deleted_at, created_at, updated_at`,
    [validated.body, nowIso, commentId],
  );

  const updatedRow = updateRes.rows[0]!;

  // 6. Replace comment_mentions
  await client.query(`DELETE FROM comment_mentions WHERE comment_id = $1`, [commentId]);

  for (const m of mentions) {
    const mentionId = 'men_' + crypto.randomUUID();
    await client.query(
      `INSERT INTO comment_mentions (
         id, comment_id, user_id, start_offset, end_offset, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [mentionId, commentId, m.userId, m.start, m.end, nowIso],
    );
  }

  await redactEditedCommentCopies(client, {
    commentId, cardId: comment.card_id, projectId: comment.project_id, workspaceId: comment.workspace_id,
  });

  // 7. Activity log fact
  await recordActivity(client, {
    workspaceId: comment.workspace_id,
    projectId: comment.project_id,
    boardId: comment.board_id,
    cardId: comment.card_id,
    actorId,
    action: 'comment_updated',
    safeChanges: { commentId, version: updatedRow.version },
    createdAt: nowIso,
  });

  // 8. Increment board snapshot_version
  await client.query(
    `UPDATE boards
     SET snapshot_version = snapshot_version + 1, updated_at = $1
     WHERE id = $2`,
    [nowIso, comment.board_id],
  );

  const authorDisplay = await getHistoricalPersonDisplay(client, comment.project_id, actorId);

  return {
    id: updatedRow.id,
    projectId: updatedRow.project_id,
    cardId: updatedRow.card_id,
    authorId: updatedRow.author_id,
    body: updatedRow.body,
    mentions,
    version: updatedRow.version,
    deletedAt: null,
    createdAt: new Date(updatedRow.created_at).toISOString(),
    updatedAt: new Date(updatedRow.updated_at).toISOString(),
    author: authorDisplay ?? undefined,
  };
}

/**
 * Deletes a comment using the tombstone pattern.
 * - Author can delete their own comment.
 * - Workspace owner and project manager can delete any comment in the project (moderation).
 * - Non-author members/viewers receive 403 FORBIDDEN.
 * - OCC check: expectedVersion must match current version (409 STALE_VERSION on mismatch).
 * - Sets deleted_at = NOW() and increments version.
 */
export async function deleteComment(
  client: pg.ClientBase,
  commentId: string,
  expectedVersion: number,
  actorId: string,
): Promise<{ success: true; id: string; version: number }> {
  await lockWritableCommentContext(client,commentId,actorId);
  // 1. Fetch comment with row lock
  const commentRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    card_id: string;
    author_id: string;
    version: number;
    deleted_at: Date | null;
    board_id: string;
    card_state: string;
  }>(
    `SELECT c.id, c.workspace_id, c.project_id, c.card_id, c.author_id, c.version,
            c.deleted_at, cd.board_id, cd.state AS card_state
     FROM comments c
     JOIN cards cd ON c.card_id = cd.id
     WHERE c.id = $1
     FOR UPDATE OF c`,
    [commentId],
  );

  if (commentRes.rows.length === 0 || !commentRes.rows[0]) {
    throw HttpError.notFound('Comment not found.', 'NOT_FOUND');
  }

  const comment = commentRes.rows[0];

  if (comment.card_state === 'trashed') {
    throw HttpError.badRequest('CARD_IS_TRASHED', 'Cannot delete a comment on a trashed card.');
  }
  if (comment.card_state === 'purged') {
    throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }

  // Already deleted comment check
  if (comment.deleted_at !== null) {
    throw HttpError.notFound('Comment not found or already deleted.', 'NOT_FOUND');
  }

  // 2. Authorization check (COM-05: Author OR workspace owner / project manager)
  if (actorId === comment.author_id) {
    // Author deleting own comment: verify they are still in the project
    await acquireWriteGrantLock(client, comment.project_id, actorId, 'member', comment.board_id);
    await acquireWritableProjectContextLock(client, comment.project_id, comment.board_id);
  } else {
    // Moderator deleting comment: requires manager or owner role
    await acquireWriteGrantLock(client, comment.project_id, actorId, 'manager', comment.board_id);
    await acquireWritableProjectContextLock(client, comment.project_id, comment.board_id);
  }

  // 3. OCC check
  if (comment.version !== expectedVersion) {
    throw HttpError.conflict('STALE_VERSION', 'Comment has been modified concurrently.');
  }

  const now = new Date();
  const nowIso = now.toISOString();

  // 4. Tombstone update: mark deleted_at = NOW(), redact body to empty string, and increment version
  const updateRes = await client.query<{ version: number }>(
    `UPDATE comments
     SET deleted_at = $1, body = '', version = version + 1, updated_at = $1
     WHERE id = $2
     RETURNING version`,
    [nowIso, commentId],
  );

  // Redact any mention spans associated with this comment
  await client.query(`DELETE FROM comment_mentions WHERE comment_id = $1`, [commentId]);

  await redactCommentCopies(client, { commentId, cardId:comment.card_id,
    projectId:comment.project_id, workspaceId:comment.workspace_id });

  const newVersion = updateRes.rows[0]!.version;

  // 5. Activity log fact
  await recordActivity(client, {
    workspaceId: comment.workspace_id,
    projectId: comment.project_id,
    boardId: comment.board_id,
    cardId: comment.card_id,
    actorId,
    action: 'comment_deleted',
    safeChanges: { commentId, deletedBy: actorId },
    createdAt: nowIso,
  });

  // 6. Increment board snapshot_version
  await client.query(
    `UPDATE boards
     SET snapshot_version = snapshot_version + 1, updated_at = $1
     WHERE id = $2`,
    [nowIso, comment.board_id],
  );

  return {
    success: true,
    id: commentId,
    version: newVersion,
  };
}
