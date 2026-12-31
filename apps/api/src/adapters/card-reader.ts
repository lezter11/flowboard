import type { Context } from 'hono';
import { HttpError } from '../http/errors.ts';
import { pageAuth } from '../http/middleware/page.ts';
import { browserCookie } from '../http/middleware/auth.ts';
import { hashSessionToken } from './session.ts';
import { viewerSql, accessSql } from './changes.ts';
import { getPool } from './postgres.ts';

const target = `SELECT c.id,c.workspace_id,c.project_id,c.board_id,c.title,
    p.key_prefix || '-' || c.card_number::text AS card_key,
    b.access_revision::text AS revision, w.owner_id=viewer.id AS owner
  FROM cards c JOIN readable b ON b.id=c.board_id AND b.project_id=c.project_id AND b.workspace_id=c.workspace_id
  JOIN projects p ON p.id=c.project_id JOIN workspaces w ON w.id=c.workspace_id
  WHERE c.id=$2 AND c.state='active'`;

export const cardContext = pageAuth(c => ({
  values: [c.req.param('cardId')],
  select: `(SELECT row_to_json(card) FROM (${target.replace('$2','$6')}) card) AS target`
}));

export function cardTarget(c: Context) {
  const row = c.get('snapshot')?.target as {
    id:string; project_id:string; board_id:string; workspace_id:string; title:string;
    card_key:string; revision:string; owner:boolean;
  } | null;
  if (!row) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  return row;
}

// Never trust an earlier lookup when reading a page or resolving its people.
// The revision also binds the cursor to the current grants.
export async function cardRead<T>(c: Context, select: string, params: unknown[]) {
  const card = cardTarget(c);
  const cookie = browserCookie(c)!;
  // LEFT keeps the viewer when the card is gone: signed out is 401, a hidden or missing card is 404.
  const result = await getPool(c).query(`SELECT payload.* FROM (${viewerSql(cookie)}) viewer
    LEFT JOIN LATERAL (
      ${accessSql}
      SELECT page.*, TRUE AS found FROM (${target}) target CROSS JOIN LATERAL (SELECT ${select}) page
      WHERE target.board_id=$3 AND target.project_id=$4 AND target.revision=$5
    ) payload ON TRUE`, [hashSessionToken(cookie), card.id, card.board_id, card.project_id, card.revision, ...params]);
  const row = result.rows[0];
  if (!row) throw HttpError.unauthorized('Invalid or missing authentication session.');
  if (!row.found) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  return row as T;
}

import { CARD_KEY_SQL, cardOptionalColumns, toCard, type CardRow } from './cards.ts';
import { creatorSql } from './cards.ts';
import { historicalSql, historicalPeople } from './rbac.ts';
import { suffixSql, computeNameSuffixes, withNameSuffix } from '../services/person-suffix.ts';

export const namesForTarget = `ARRAY(SELECT row_to_json(person) FROM (${suffixSql.replaceAll('$1','target.project_id')}) person)`;

export async function cardDetails(c: Context) {
  const opt = await cardOptionalColumns(getPool(c));
  const row = await cardRead<{
    item: CardRow; assignees:string[]; comments:number; images:number;
    names: Parameters<typeof computeNameSuffixes>[0];
    people: Parameters<typeof historicalPeople>[0];
    original: {id:string;title:string} | null;
    creator: {id:string;display_name:string;avatar_url:string|null;active:boolean} | null;
  }>(c, `(SELECT row_to_json(detail) FROM (
      SELECT id, workspace_id, project_id, board_id, column_id, title, description, priority,
        to_char(due_date, 'YYYY-MM-DD') AS due_date, position::text, version, state, deleted_at,
        deleted_by, restore_until, created_at, updated_at, ${CARD_KEY_SQL}, duplicate_of_card_id, document_links,
        ${opt.repeat ? 'TRUE AS repeat_available,repeat_rule' : 'FALSE AS repeat_available'},
        ${opt.approval ? 'TRUE AS approval_available,approval' : 'FALSE AS approval_available'}
      FROM cards WHERE id=target.id
    ) detail) AS item,
    ARRAY(SELECT user_id FROM card_assignees WHERE card_id=target.id ORDER BY created_at) AS assignees,
    (SELECT count(*)::int FROM comments WHERE card_id=target.id AND deleted_at IS NULL) AS comments,
    (SELECT count(*)::int FROM card_images WHERE card_id=target.id) AS images,
    ${namesForTarget} AS names,
    ARRAY(SELECT row_to_json(person) FROM (${historicalSql.replaceAll('$1','target.project_id')
      .replace('$2','ARRAY(SELECT user_id FROM card_assignees WHERE card_id=target.id)')}) person) AS people,
    (SELECT json_build_object('id',o.id,'title',o.title) FROM cards d JOIN cards o ON o.id=d.duplicate_of_card_id
      WHERE d.id=target.id AND o.board_id=target.board_id AND o.state='active' AND o.duplicate_of_card_id IS NULL) AS original,
    (SELECT row_to_json(creator) FROM (${creatorSql.replaceAll('$1','target.id').replaceAll('$2','target.workspace_id')
      .replaceAll('$3','target.project_id')}) creator) AS creator`, []);
  const card = toCard(row.item,row.assignees,row.comments,row.images);
  if (row.original) card.duplicateOriginal = row.original;
  const suffixes = computeNameSuffixes(row.names);
  const people = historicalPeople(row.people,suffixes);
  const creator = row.creator;
  card.createdBy = creator ? withNameSuffix({
    id:creator.id, displayName:creator.display_name, avatarUrl:creator.avatar_url, activeInProject:creator.active
  },suffixes) : null;
  return {card,people:row.assignees.flatMap(id => people.get(id) ?? [])};
}
