import { pinAccessSql } from '../../adapters/pinned-boards.ts';
import type { Context, MiddlewareHandler } from 'hono';
import { SNAPSHOT_HEADER, type ChangeCheck } from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { accessSql, tokenSql, viewerSql } from '../../adapters/changes.ts';
import { hashSessionToken, isLegacyGoogleEmailSession } from '../../adapters/session.ts';
import { invalidateSchemaOnError } from '../../adapters/schema-ready.ts';
import { limitsOf } from '../../services/limits.ts';
import { HttpError } from '../errors.ts';
import { authMiddleware, browserCookie } from './auth.ts';
import { limitPerson } from './rate-limit.ts';
import { readHostedMcpContext } from '../hosted-mcp-context.ts';

type Page = {
  select: string;
  values?: unknown[];
  board?: string;
  project?: string;
  overview?: string;
  scope?: keyof ChangeCheck;
};
declare module 'hono' {
  interface ContextVariableMap {
    snapshot?: Record<string, unknown>;
  }
}

// A lateral SELECT (a query evaluated for each viewer) preserves the viewer
// even for an empty inbox or missing board. No viewer always means 401.
// $1..$5 match /changes. Route-specific parameters start at $6.
export function pageAuth(build: (c: Context, probe: boolean) => Page | Promise<Page>): MiddlewareHandler {
  return async (c, next) => {
    const cookie = browserCookie(c);
    if (!cookie || c.req.header('Authorization') !== undefined || readHostedMcpContext(c.req.raw)
      || c.get('authType') === 'token') return authMiddleware(c, next);

    const pool = getPool(c);
    const legacy = isLegacyGoogleEmailSession(cookie);
    async function run(probe: boolean) {
      const page = await build(c, probe);
      const tokens = await tokenSql(pool, probe, page.scope ?? 'session');
      let token = page.scope ? tokens[page.scope] : 'NULL AS revision';
      if (page.overview) {
        const all = await tokenSql(pool, probe, 'boards');
        token = `(SELECT json_build_array(t.session,t."projectBoards"->>($6::text),t.boards)
          FROM (SELECT ${tokens.session},${tokens.projectBoards},
            ${all.boards.replace('$2::text[]','ARRAY(SELECT id FROM readable WHERE project_id=$6 AND NOT archived)')}) t) AS overview_token`;
      }
      const flags = page.scope === 'pins' ? `FROM LATERAL (SELECT ${pinAccessSql} AS can_pin) rights` : '';
      const result = await pool.query(`WITH signed_in AS MATERIALIZED (${viewerSql(cookie!)})
        SELECT viewer.id,viewer.email,viewer.display_name,viewer.avatar_url, payload.*
        FROM signed_in viewer CROSS JOIN LATERAL (
          ${accessSql}
          SELECT ${page.scope === 'pins' ? token.replace(pinAccessSql, 'rights.can_pin') : token}, ${page.select}
          ${flags}
          WHERE $2::text[] IS NOT NULL AND $3::text[] IS NOT NULL AND $4::text IS NOT NULL AND $5::boolean IS NOT NULL
        ) payload`, [hashSessionToken(cookie!), page.board ? [page.board] : [], page.project || page.overview ? [page.project ?? page.overview] : [],
        JSON.stringify(limitsOf(c)), legacy, ...page.values ?? []]);
      return { row: result.rows[0], page };
    }

    let result;
    try {
      result = await run(false);
    } catch (error) {
      invalidateSchemaOnError(error as Error);
      if (['42P01','42703','42501'].includes((error as {code?:string}).code ?? '')) {
        result = await run(true);
      } else {
        // Request validation and calendar errors still follow sign-in and the person limit.
        return authMiddleware(c, async () => { throw error; });
      }
    }
    const { row, page } = result;
    if (!row) throw HttpError.unauthorized('Invalid or missing authentication session.');
    c.set('actor', { id: row.id, email: row.email, displayName: row.display_name, avatarUrl: row.avatar_url });
    c.set('sessionId', hashSessionToken(cookie));
    c.set('legacyGoogleEmailSession', legacy);
    c.set('authType', 'session');
    await limitPerson(c);
    c.set('snapshot', row);
    await next();
    if (c.res.ok && page.overview && row.overview_token) {
      const header = JSON.stringify(row.overview_token);
      if (header.length < 6000 && /^[ -~]+$/.test(header)) c.header(SNAPSHOT_HEADER, header);
    }
    const revision = page.scope && row[page.scope];
    const token = page.board ? revision?.[page.board] : page.project ? revision?.[page.project] : revision;
    if (c.res.ok && typeof token === 'string') c.header(SNAPSHOT_HEADER, token);
  };
}
