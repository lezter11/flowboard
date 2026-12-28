import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { TestContext } from 'node:test';
import { lifecycleFixture } from './lifecycle-fixture.ts';

export const TEST_ORIGIN = 'https://flowboard.example';
/** Synthetic. GitHub is never called: every delivery here is made and signed by the test. */
export const testCursorSecret = () => crypto.randomBytes(32).toString('hex');

export function setEnv(t: TestContext, values: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
}

export const sign = (secret: string, body: string | Uint8Array) =>
  'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

export interface PrOptions {
  action?: string; number?: number; title?: string; body?: string | null; branch?: string; state?: 'open' | 'closed';
  merged?: boolean; draft?: boolean; at?: string; repository?: string; repositoryId?: number; private?: boolean; headRepositoryId?: number; url?: string;
}
/** The documented fields of a pull_request event that Flowboard reads, plus ones it must ignore. */
export function prPayload(o: PrOptions = {}) {
  const repository = o.repository ?? 'acme/website', number = o.number ?? 12, repositoryId = o.repositoryId ?? 501;
  return {
    action: o.action ?? 'opened', number,
    pull_request: {
      id: 9000 + number, number, html_url: o.url ?? `https://github.com/${repository}/pull/${number}`,
      title: o.title ?? 'Add sign-in', body: o.body ?? null, state: o.state ?? 'open', merged: o.merged ?? false, draft: o.draft ?? false,
      updated_at: o.at ?? '2026-12-26T10:00:00Z', user: { login: 'octocat', id: 1 },
      head: { ref: o.branch ?? 'main-work', sha: 'a'.repeat(40), repo: { id: o.headRepositoryId ?? repositoryId } },
    },
    repository: { id: repositoryId, full_name: repository, private: o.private ?? true },
    sender: { login: 'octocat', id: 1 },
  };
}

export async function githubFixture(t: TestContext, legacy: boolean | number = false, runtime = false) {
  setEnv(t, { CURSOR_SECRET: testCursorSecret(), APP_ORIGIN: TEST_ORIGIN });
  const f = await lifecycleFixture(t, legacy, runtime);
  // A second project with the same key prefix, and a second board most people cannot open.
  await f.pool.query("INSERT INTO projects(id,workspace_id,name,created_at,updated_at) VALUES('prj2','ws','Sibling',NOW(),NOW())");
  for (const [board, project, column, card, title] of [['brd2', 'prj2', 'col_s', 'sibling_card', 'Sibling secret'], ['brd3', 'prj', 'col_p', 'private_card', 'Private board card']] as const) {
    await f.pool.query("INSERT INTO boards(id,workspace_id,project_id,name,created_at,updated_at) VALUES($1,'ws',$2,$1,NOW(),NOW())", [board, project]);
    await f.pool.query("INSERT INTO columns(id,workspace_id,project_id,board_id,name,color,category,position,created_at,updated_at) VALUES($1,'ws',$2,$3,'Todo','#64748b','todo',0,NOW(),NOW())", [column, project, board]);
    await f.pool.query("INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,priority,position,state,created_at,updated_at,card_number) VALUES($1,'ws',$2,$3,$4,$5,'medium',1000,'active',NOW(),NOW(),$6)", [card, project, board, column, title, card === 'sibling_card' ? 200001 : 200002]);
  }
  const key = async (card: string) => (await f.pool.query<{ key: string }>(
    "SELECT p.key_prefix || '-' || c.card_number AS key FROM cards c JOIN projects p ON p.id=c.project_id WHERE c.id=$1", [card])).rows[0]!.key;
  const read = async <T = any>(response: Response, status = 200): Promise<T> => {
    const text = await response.text();
    assert.equal(response.status, status, text);
    return JSON.parse(text).data as T;
  };
  const connect = async (repositories: string[] = [], actor = 'manager', project = 'prj') =>
    read<{ connection: any; secret: string }>(await f.request('POST', `/projects/${project}/github`, actor, { repositories }), 201);
  const deliver = (c: { connection: { id: string }; secret: string }, payload: unknown, o: { event?: string; delivery?: string; signature?: string; headers?: Record<string, string>; raw?: string } = {}) => {
    const body = o.raw ?? JSON.stringify(payload);
    return f.app.request(`${TEST_ORIGIN}/api/v1/webhooks/github/${c.connection.id}`, {
      method: 'POST', body,
      headers: {
        'content-type': 'application/json', 'user-agent': 'GitHub-Hookshot/test', 'x-github-event': o.event ?? 'pull_request',
        'x-github-delivery': o.delivery ?? crypto.randomUUID(), 'x-hub-signature-256': o.signature ?? sign(c.secret, body), ...o.headers,
      },
    });
  };
  const result = async (response: Response, status = 200) => (await read<{ result: string }>(response, status)).result;
  const pulls = async (card: string, actor = 'member') => read<any[]>(await f.request('GET', `/cards/${card}/pull-requests`, actor));
  const history = async (card: string) => (await f.pool.query<{ action: string; actor_id: string; safe_changes: any }>(
    "SELECT action,actor_id,safe_changes FROM activity_log WHERE card_id=$1 AND action LIKE 'pull_request%' ORDER BY created_at,id", [card])).rows;
  const count = async (table: string) => Number((await f.pool.query(`SELECT COUNT(*) FROM ${table}`)).rows[0].count);
  return { ...f, key, read, connect, deliver, result, pulls, history, count };
}
