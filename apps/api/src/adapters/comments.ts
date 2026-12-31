import { accessSql } from './changes.ts';
import { historicalSql, historicalPeople } from './rbac.ts';
import { namesForTarget } from './card-reader.ts';
import { receiptLookupSql, parseReceipt, type ReceiptRow } from './idempotency.ts';
import { visibleRecipient } from './notifications.ts';
import { computeNameSuffixes, withNameSuffix } from '../services/person-suffix.ts';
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
  assertSaveLock,
  type SaveLock,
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

interface CommentPerson {
  user_id: string;
  display_name: string;
  is_owner: boolean;
  joined_at: string;
  role: NonNullable<PersonDisplay['scopedRole']>;
  avatar_url: string | null;
  eligible: boolean;
}

// One project-wide names list keeps duplicate-name numbering consistent. Only
// the author and submitted users need profiles and board eligibility checks.
// As in getEligibleMentionees, never lock target memberships after the board.
const commentPeople = `(SELECT json_agg(person) FROM (
  SELECT u.id AS user_id, u.display_name, TRUE AS is_owner, w.created_at AS joined_at,
         'owner' AS role, u.avatar_url, u.id=ANY(target.selected) AS eligible
  FROM workspaces w JOIN users u ON u.id=w.owner_id WHERE w.id=cd.workspace_id
  UNION ALL
  SELECT u.id,u.display_name,FALSE,pm.created_at,pm.role::text,
         CASE WHEN u.id=ANY(target.selected) THEN u.avatar_url END,
         u.id=ANY(target.selected) AND EXISTS (
           SELECT 1 FROM board_grants g WHERE g.user_id=u.id AND g.board_id=cd.board_id
             AND g.project_id=cd.project_id AND g.workspace_id=cd.workspace_id
         )
  FROM project_memberships pm JOIN users u ON u.id=pm.user_id
  JOIN workspaces w ON w.id=cd.workspace_id
  WHERE pm.project_id=cd.project_id AND pm.status='active' AND pm.user_id<>w.owner_id
) person) AS people`;

function commentProfiles(rows: CommentPerson[]) {
  const suffixes = computeNameSuffixes(rows);
  const people = new Map<string, PersonDisplay>();
  for (const row of rows) {
    if (!row.eligible) continue;
    people.set(row.user_id, withNameSuffix({
      id: row.user_id, displayName: row.display_name, avatarUrl: row.avatar_url,
      scopedRole: row.role, activeInProject: true, assignable: row.role !== 'viewer', mentionable: true,
    }, suffixes));
  }
  return people;
}

function validateMentions(
  people: ReadonlyMap<string, PersonDisplay>,
  body: string,
  mentions: MentionSpan[],
  historicalTokens: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): void {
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

function mentionRows(mentions: MentionSpan[]) {
  return JSON.stringify(mentions.map(m => ({
    id: 'men_' + crypto.randomUUID(), user_id: m.userId, start_offset: m.start, end_offset: m.end,
  })));
}

// Use the saved row for both creates and edits. The board has already been
// locked by the writer. Inserted spans have fresh IDs, disjoint from deleted IDs.
const commentEffects = `spans AS (
  INSERT INTO comment_mentions (id, comment_id, user_id, start_offset, end_offset, created_at)
  SELECT m.id, s.id, m.user_id, m.start_offset, m.end_offset, s.updated_at
  FROM saved s CROSS JOIN jsonb_to_recordset($4::jsonb)
    AS m(id text,user_id text,start_offset int,end_offset int)
), revised AS (
  UPDATE boards SET snapshot_version=snapshot_version+1, updated_at=s.updated_at
  FROM saved s WHERE boards.id=$5
)`;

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
  held?: SaveLock,
): Promise<Comment> {
  const validated = parseOrThrow(postCommentInputSchema, input);

  const mentions = validated.mentions ?? [];
  const selected = [actorId, ...mentions.map(m => m.userId)];
  const cardRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    board_id: string;
    state: string;
    people: CommentPerson[];
  }>(
    `WITH target AS (SELECT $2::text[] AS selected)
     SELECT cd.id, cd.workspace_id, cd.project_id, cd.board_id, cd.state, ${commentPeople}
     FROM cards cd CROSS JOIN target WHERE cd.id=$1 FOR SHARE OF cd`,
    [cardId, selected],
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

  if (held) {
    if (held.cardId !== cardId) throw new Error('Card does not match comment save lock');
    assertSaveLock(held, client, card.project_id, actorId, 'member', card.board_id);
  } else {
    await acquireWriteGrantLock(client, card.project_id, actorId, 'member', card.board_id);
    await acquireWritableProjectContextLock(client, card.project_id, card.board_id);
  }

  const people = commentProfiles(card.people);
  validateMentions(people, validated.body, mentions);

  const commentId = 'cmt_' + crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const uniqueMentionees = [...new Set(mentions.map(m => m.userId))].filter(id => id !== actorId);
  const alerts = uniqueMentionees.map(user_id => ({ id: 'not_' + crypto.randomUUID(), user_id }));
  const preview = validated.body.length > 200 ? validated.body.slice(0, 197) + '...' : validated.body;
  const result = await client.query<{
    id: string; project_id: string; card_id: string; author_id: string; body: string;
    version: number; created_at: Date; updated_at: Date; recipients: string[][] | null;
  }>(
    `WITH saved AS (
       INSERT INTO comments (id, workspace_id, project_id, card_id, author_id, body, version, deleted_at, created_at, updated_at)
       VALUES ($1,$6,$7,$8,$9,$2,1,NULL,$3,$3)
       RETURNING *
     ), ${commentEffects}, alerts AS (
       INSERT INTO notifications AS n (
         id,workspace_id,project_id,user_id,type,title,body,link,read,created_at,card_id,comment_id
       )
       SELECT a.id,s.workspace_id,s.project_id,a.user_id,'mention',
              (SELECT display_name FROM users WHERE id=s.author_id) || ' mentioned you on a card',
              $11,$12,FALSE,s.created_at,s.card_id,s.id
       FROM saved s CROSS JOIN jsonb_to_recordset($10::jsonb) AS a(id text,user_id text)
       RETURNING ${visibleRecipient()}
     ), delivery AS (
       INSERT INTO outbox (id,workspace_id,project_id,event_type,payload,status,retry_count,next_retry_at,created_at)
       SELECT $13,workspace_id,project_id,'comment.created',$14,'pending',0,least(created_at,now()),created_at FROM saved
     )
     SELECT s.*, (SELECT json_agg(recipient) FROM alerts) AS recipients FROM saved s`,
    [commentId, validated.body, nowIso, mentionRows(mentions), card.board_id,
      card.workspace_id, card.project_id, cardId, actorId, JSON.stringify(alerts), preview,
      `/projects/${card.project_id}/boards/${card.board_id}?cardId=${card.id}`,
      'out_' + crypto.randomUUID(), JSON.stringify({ commentId, cardId, authorId: actorId, mentions: uniqueMentionees })],
  );
  const commentRow = result.rows[0]!;
  for (const sessions of commentRow.recipients ?? []) changed('notifySessions', ...sessions);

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
    author: people.get(actorId),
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

interface LockedComment {
  id: string;
  workspace_id: string;
  project_id: string;
  card_id: string;
  author_id: string;
  body: string;
  version: number;
  deleted_at: string | null;
  card_state: string;
  board_id: string;
  previous: { user_id: string; start_offset: number; end_offset: number }[] | null;
  people: CommentPerson[];
}

// The board and source card are already locked. Start a fresh statement so a
// waiting editor sees the winning edit's persisted spans and receipt.
const commentForEdit = `SELECT c.id,c.workspace_id,c.project_id,c.card_id,c.author_id,c.body,c.version,c.deleted_at,
         cd.state AS card_state,cd.board_id, ${commentPeople},
         (SELECT json_agg(m) FROM comment_mentions m WHERE m.comment_id=c.id) AS previous
  FROM target JOIN comments c ON c.id=target.id JOIN cards cd ON c.card_id=cd.id
  FOR UPDATE OF c`;

export async function lookupCommentEdit(
  client: pg.ClientBase, actorId: string, projectId: string, key: string,
  methodPath: string, commentId: string, body: EditCommentInput,
) {
  const result = await client.query<{ receipt: ReceiptRow | null; row: LockedComment | null }>(
    `WITH receipt AS (${receiptLookupSql}), target AS (
       SELECT $4::text AS id, $5::text[] AS selected WHERE NOT EXISTS (SELECT FROM receipt)
     ), locked AS (${commentForEdit})
     SELECT (SELECT row_to_json(r) FROM receipt r) AS receipt,
            (SELECT row_to_json(l) FROM locked l) AS row`,
    [actorId, projectId, key, commentId, [actorId, ...(body.mentions ?? []).map(m => m.userId)]],
  );
  const { receipt, row } = result.rows[0]!;
  return { replay: parseReceipt(receipt ?? undefined, methodPath, body), row };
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
  held?: SaveLock,
  locked?: LockedComment | null,
): Promise<Comment> {
  const validated = parseOrThrow(editCommentInputSchema, input);
  if (!held) await lockWritableCommentContext(client,commentId,actorId);
  const mentions = validated.mentions ?? [];
  const comment = held ? locked : (await client.query<LockedComment>(
    `WITH target AS (SELECT $1::text AS id, $2::text[] AS selected) ${commentForEdit}`,
    [commentId, [actorId, ...mentions.map(m => m.userId)]],
  )).rows[0];
  if (!comment || comment.id !== commentId) throw HttpError.notFound('Comment not found.', 'NOT_FOUND');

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

  // Author only check (COM-04: moderators can delete, not edit someone else's comment)
  if (actorId !== comment.author_id) {
    throw HttpError.forbidden('Only the author can edit this comment.', 'FORBIDDEN');
  }

  if (held) {
    if (held.cardId !== comment.card_id) throw new Error('Card does not match comment save lock');
    assertSaveLock(held, client, comment.project_id, actorId, 'member', comment.board_id);
  }

  // OCC check
  if (comment.version !== validated.expectedVersion) {
    throw HttpError.conflict('STALE_VERSION', 'Comment has been modified concurrently.');
  }

  const people = commentProfiles(comment.people);
  // Only persisted spans prove an old display name belonged to this recipient. A caller
  // cannot invent arbitrary historical names, and current board eligibility still applies.
  const historicalTokens = new Map<string, Set<string>>();
  for (const span of comment.previous ?? []) {
    const tokens = historicalTokens.get(span.user_id) ?? new Set<string>();
    tokens.add(comment.body.slice(span.start_offset, span.end_offset));
    historicalTokens.set(span.user_id, tokens);
  }
  validateMentions(people, validated.body, mentions, historicalTokens);

  const nowIso = new Date().toISOString();

  const updateRes = await client.query<{
    id: string; project_id: string; card_id: string; author_id: string; body: string;
    version: number; created_at: Date; updated_at: Date;
  }>(
    `WITH saved AS (
       UPDATE comments SET body=$2, version=version+1, updated_at=$3
       WHERE id=$1 RETURNING *
     ), removed AS (
       DELETE FROM comment_mentions WHERE comment_id=$1
     ), ${commentEffects}
     SELECT * FROM saved`,
    [commentId, validated.body, nowIso, mentionRows(mentions), comment.board_id],
  );
  const updatedRow = updateRes.rows[0]!;

  await redactEditedCommentCopies(client, {
    commentId, cardId: comment.card_id, projectId: comment.project_id, workspaceId: comment.workspace_id,
  });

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
    author: people.get(actorId),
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

  // OCC check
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
