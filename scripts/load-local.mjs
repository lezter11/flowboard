// Node 24, pg_trgm installed, and either PostgreSQL 17+ server tools on PATH or
// FLOWBOARD_LOAD_DATABASE_URL pointing at localhost/127.0.0.1 and a *_load_test database.
// Run from the checkout root. Remote databases and other database env vars are always refused.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { runMigrations } from '../apps/api/src/adapters/migrations.ts';
import { getBoardSnapshot } from '../apps/api/src/adapters/boards.ts';
import { lockProjectBoardReadScope, lockTaskReader } from '../apps/api/src/adapters/board-grants-foundation.ts';
import { getMyTasks, searchProjectCards } from '../apps/api/src/adapters/cards.ts';
import { githubTablesReady } from '../apps/api/src/adapters/github.ts';
import { listNotifications } from '../apps/api/src/adapters/notifications.ts';
import { checklistCountsLateral, descriptionExcerpt } from '../apps/api/src/services/checklist-sql.ts';

export function validateLoadDatabaseUrl(raw) {
  if (typeof raw !== 'string' || !raw || /[\u0000-\u0020\u007f\\]/.test(raw)) {
    throw new Error('FLOWBOARD_LOAD_DATABASE_URL must be a local postgres URL for a database ending in _load_test.');
  }
  let url;
  try { url = new URL(raw); } catch {
    throw new Error('FLOWBOARD_LOAD_DATABASE_URL must be a local postgres URL for a database ending in _load_test.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.search !== ''
    || url.hash !== ''
    || !/^\/[A-Za-z0-9_-]+_load_test$/.test(url.pathname)) {
    throw new Error('FLOWBOARD_LOAD_DATABASE_URL must use host 127.0.0.1 or localhost, no query parameters, and a database name ending in _load_test.');
  }
  return raw;
}

export function checkLocal(args, env) {
  if (args.some(arg => arg !== '--combined' && arg !== '--explain') || Object.keys(env).some(key =>
    key === 'DATABASE_URL' || key.startsWith('PG') || key === 'ALLOW_REMOTE_DB')) {
    throw new Error('Only a fresh local PostgreSQL cluster or FLOWBOARD_LOAD_DATABASE_URL is supported. Remove database settings and URL arguments.');
  }
  if (env.FLOWBOARD_LOAD_DATABASE_URL !== undefined) {
    return validateLoadDatabaseUrl(env.FLOWBOARD_LOAD_DATABASE_URL);
  }
  return null;
}

export function workload(combined, { includeWork = false } = {}) {
  const jobs = [];
  for (let i = 0; i < 500; i++) {
    const actor = 'u' + i;
    const time = i * 30; // 500 visible tabs staggered across one 15-second cycle
    for (let b = 0; b < (combined ? 3 : 1); b++) {
      jobs.push({ time, actor, kind: 'snapshot', board: 'b' + b });
    }
    if (includeWork) {
      jobs.push({ time: time + 5, actor, kind: 'work' });
      jobs.push({ time: time + 15, actor, kind: 'work-project', project: i % 30 === 0 ? 'p' : 'p' + (i % 30) });
    }
    jobs.push({ time: time + 10, actor, kind: 'inbox' });
    // Stress assumption: each person searches once per cycle.
    jobs.push({ time: time + 20, actor, kind: 'search', term: ['launch', 'qa', 'milestone'][i % 3] });
  }
  return jobs;
}

const seed = `
  INSERT INTO users(id,email,display_name,created_at,updated_at)
    SELECT 'u'||i,i||'@example.invalid','Person '||i,now(),now() FROM generate_series(0,500) i;
  INSERT INTO workspaces(id,name,timezone,owner_id,created_at,updated_at)
    VALUES ('w','Synthetic','UTC','u500',now(),now());
  INSERT INTO projects(id,workspace_id,name,created_at,updated_at)
    SELECT CASE WHEN i=0 THEN 'p' ELSE 'p'||i END,'w','Project '||i,now(),now()
    FROM generate_series(0,29) i;
  INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at)
    SELECT CASE WHEN p.id='p' THEN 'm'||i ELSE p.id||'-m'||i END,
      p.id,'w','u'||i,'member','active',now(),now()
    FROM projects p CROSS JOIN generate_series(0,499) i;
  INSERT INTO boards(id,workspace_id,project_id,name,created_at,updated_at)
    SELECT 'b'||i,'w','p','Board '||i,now(),now() FROM generate_series(0,9) i;
  INSERT INTO boards(id,workspace_id,project_id,name,created_at,updated_at)
    SELECT 'p'||p||'-b'||b,'w','p'||p,'Project '||p||' Board '||b,now(),now()
    FROM generate_series(1,29) p CROSS JOIN generate_series(0,1) b;
  INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by)
    SELECT b.id,b.project_id,b.workspace_id,m.user_id,'u500'
    FROM boards b JOIN project_memberships m
      ON m.project_id=b.project_id AND m.workspace_id=b.workspace_id;
  INSERT INTO columns(id,workspace_id,project_id,board_id,name,color,category,position,created_at,updated_at)
    SELECT b.id||'-'||i,b.workspace_id,b.project_id,b.id,'Column '||i,
      CASE WHEN b.project_id<>'p' AND i=3 THEN 'green' ELSE 'blue' END,
      CASE WHEN b.project_id<>'p' AND i=3 THEN 'done' ELSE 'todo' END,
      i,now(),now()
    FROM boards b CROSS JOIN generate_series(0,3) i;
  INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,description,priority,position,state,created_at,updated_at)
    SELECT 'c'||i,'w','p','b'||(i%10),'b'||(i%10)||'-'||((i/10)%4),
      CASE WHEN i%101=0 THEN 'Launch ' WHEN i%5=0 THEN 'QA ' ELSE 'Task ' END||i,
      CASE WHEN i%79=0 THEN 'Milestone' ELSE 'Notes' END,'none',i,'active',now(),now()
    FROM generate_series(0,19999) i;
  INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,description,priority,due_date,position,state,created_at,updated_at)
    SELECT 'p'||p||'-c'||i,'w','p'||p,'p'||p||'-b'||(i%2),
      'p'||p||'-b'||(i%2)||'-'||CASE WHEN i<500 THEN ((i/2)%3) ELSE 3 END,
      'Work Task '||p||'-'||i,'Notes',
      (ARRAY['none','low','medium','high','urgent'])[1+(i%5)],
      CASE WHEN i%4=0 THEN NULL ELSE current_date + ((i%21)-7) END,
      i,'active',now(),now()
    FROM generate_series(1,29) p CROSS JOIN generate_series(0,599) i;
  INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
    SELECT 'c'||i,'u'||(i%500),'w','p',now() FROM generate_series(0,19999) i;
  INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
    SELECT 'p'||p||'-c'||i,'u'||((p*17+i)%500),'w','p'||p,now()
    FROM generate_series(1,29) p CROSS JOIN generate_series(0,599) i;
  INSERT INTO comments(id,workspace_id,project_id,card_id,author_id,body,created_at,updated_at)
    SELECT 'comment'||i,'w','p','c'||(i%20000),'u'||(i%500),'Update',now(),now() FROM generate_series(0,39999) i;
  INSERT INTO card_images(id,workspace_id,project_id,card_id,uploader_id,filename,byte_length,content_type,storage_key,sha256,created_at,updated_at)
    SELECT id,'w','p',id,'u500','photo.png',100,'image/png',id,repeat('a',64),now(),now() FROM cards WHERE project_id='p';
  INSERT INTO notifications(id,workspace_id,project_id,card_id,user_id,type,title,body,link,created_at)
    SELECT 'n'||i,'w','p','c'||i,'u'||(i%500),'mention','Mention','Update','/board',now() FROM generate_series(0,19999) i;
  ANALYZE;
`;

export function explainQueries(hasGithubTables = false) {
  const pullSelect = hasGithubTables
    ? `(SELECT json_build_object('state', pr.state, 'count', count(*) OVER ())
         FROM card_pull_requests cp JOIN github_pull_requests pr
           ON pr.id = cp.pull_request_id AND pr.project_id = cp.project_id AND pr.workspace_id = cp.workspace_id
         WHERE cp.card_id = f.id AND cp.project_id = f.project_id AND cp.workspace_id = f.workspace_id
         ORDER BY pr.github_updated_at DESC, pr.id LIMIT 1) AS pull_request`
    : 'NULL AS pull_request';
  return [
    {
      name: 'My work (all 30 projects)',
      sql: `SELECT
         c.id, c.board_id, c.column_id, c.title, c.priority,
         to_char(c.due_date, 'YYYY-MM-DD') AS due_date, c.position::TEXT,
         c.version, c.created_at, c.updated_at,
         p.name AS project_name, b.name AS board_name, col.name AS column_title,
         p.key_prefix || '-' || c.card_number::text AS card_key
       FROM cards c
       JOIN card_assignees ca ON ca.card_id = c.id AND ca.project_id = c.project_id
       JOIN projects p ON c.project_id = p.id
       JOIN boards b ON c.board_id = b.id AND b.project_id=p.id AND b.workspace_id=p.workspace_id
       JOIN columns col ON c.column_id = col.id AND col.board_id=b.id AND col.deleted_at IS NULL
       JOIN workspaces w ON p.workspace_id = w.id
       LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = $1 AND pm.status = 'active'
       WHERE c.state = 'active' AND c.duplicate_of_card_id IS NULL
         AND p.archived = FALSE AND b.archived = FALSE
         AND ca.user_id = $1
         AND ($2::text IS NULL OR c.project_id = $2)
         AND (w.owner_id = $1 OR pm.id IS NOT NULL)
         AND (w.owner_id = $1 OR EXISTS (
           SELECT 1 FROM board_grants bg WHERE bg.board_id = c.board_id
             AND bg.project_id = c.project_id AND bg.user_id = $1))
         AND col.category <> 'done'
       ORDER BY c.due_date ASC NULLS LAST, c.id ASC
       LIMIT $3`,
      params: ['u0', null, 51],
    },
    {
      name: 'My work (one project)',
      sql: `SELECT
         c.id, c.board_id, c.column_id, c.title, c.priority,
         to_char(c.due_date, 'YYYY-MM-DD') AS due_date, c.position::TEXT,
         c.version, c.created_at, c.updated_at,
         p.name AS project_name, b.name AS board_name, col.name AS column_title,
         p.key_prefix || '-' || c.card_number::text AS card_key
       FROM cards c
       JOIN card_assignees ca ON ca.card_id = c.id AND ca.project_id = c.project_id
       JOIN projects p ON c.project_id = p.id
       JOIN boards b ON c.board_id = b.id AND b.project_id=p.id AND b.workspace_id=p.workspace_id
       JOIN columns col ON c.column_id = col.id AND col.board_id=b.id AND col.deleted_at IS NULL
       JOIN workspaces w ON p.workspace_id = w.id
       LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = $1 AND pm.status = 'active'
       WHERE c.state = 'active' AND c.duplicate_of_card_id IS NULL
         AND p.archived = FALSE AND b.archived = FALSE
         AND ca.user_id = $1
         AND c.project_id = $2
         AND ca.project_id = $2
         AND (w.owner_id = $1 OR pm.id IS NOT NULL)
         AND (w.owner_id = $1 OR EXISTS (
           SELECT 1 FROM board_grants bg WHERE bg.board_id = c.board_id
             AND bg.project_id = c.project_id AND bg.user_id = $1))
         AND col.category <> 'done'
         AND c.board_id = ANY($3::text[])
       ORDER BY c.due_date ASC NULLS LAST, c.id ASC
       LIMIT $4`,
      params: ['u0', 'p1', ['p1-b0', 'p1-b1'], 51],
    },
    {
      name: 'Board snapshot',
      sql: `WITH filtered_cards AS (
         SELECT
           c.id, c.board_id, c.column_id, c.title,
           c.project_id, c.workspace_id, p.key_prefix || '-' || c.card_number::text AS card_key,
           ${descriptionExcerpt('c.description')} AS description_excerpt,
           c.description, c.priority, TO_CHAR(c.due_date, 'YYYY-MM-DD') AS due_date,
           c.position, c.version, c.created_at, c.updated_at,
           ROW_NUMBER() OVER (PARTITION BY c.column_id ORDER BY c.position ASC, c.id ASC) AS row_num
         FROM cards c
         JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL
         JOIN projects p ON p.id = c.project_id
         WHERE c.board_id = $1 AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
       )
       SELECT f.id, f.board_id, f.column_id, f.title, f.card_key, f.description_excerpt, f.priority, f.due_date, f.position, f.version,
              f.created_at, f.updated_at,
              (SELECT COUNT(*)::int FROM comments WHERE card_id = f.id AND deleted_at IS NULL) AS comment_count,
              (SELECT COUNT(*)::int FROM card_images WHERE card_id = f.id) AS image_count,
              ARRAY(SELECT user_id FROM card_assignees WHERE card_id = f.id ORDER BY user_id ASC) AS assignee_ids,
              ${pullSelect}, f.row_num, checklist.checklist_total, checklist.checklist_done
       FROM (SELECT * FROM filtered_cards WHERE row_num <= $2) f
       ${checklistCountsLateral('f.description')}
       ORDER BY f.column_id, f.row_num ASC`,
      params: ['b0', 15],
    },
    {
      name: 'Card search',
      sql: `SELECT
         c.id, c.board_id, c.column_id, c.title, c.priority,
         to_char(c.due_date, 'YYYY-MM-DD') AS due_date, c.position::TEXT,
         c.version, c.created_at, c.updated_at
       FROM cards c
       JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL
       JOIN projects p ON p.id = c.project_id
       JOIN workspaces w ON w.id = p.workspace_id
       WHERE c.project_id = $1 AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
         AND (w.owner_id = $2 OR EXISTS (
           SELECT 1 FROM project_memberships pm JOIN board_grants bg
             ON bg.project_id = pm.project_id AND bg.user_id = pm.user_id
           WHERE pm.project_id = c.project_id AND pm.user_id = $2
             AND pm.status = 'active' AND bg.board_id = c.board_id))
         AND (c.title ILIKE $3 OR c.description ILIKE $3)
       ORDER BY c.position ASC, c.id ASC
       LIMIT $4`,
      params: ['p', 'u0', '%launch%', 51],
    },
  ];
}

async function printExplain(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const hasGithub = await githubTablesReady(client);
    for (const entry of explainQueries(hasGithub)) {
      const result = await client.query(`EXPLAIN (ANALYZE, BUFFERS)\n${entry.sql}`, entry.params);
      console.log(`\n=== EXPLAIN (ANALYZE, BUFFERS): ${entry.name} ===`);
      for (const row of result.rows) console.log(row['QUERY PLAN']);
    }
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function read(pool, job) {
  let rows;
  if (job.kind === 'snapshot') {
    rows = (await getBoardSnapshot(pool, job.board, job.actor)).columns.flatMap(column => column.cards);
  } else if (job.kind === 'search') {
    rows = (await searchProjectCards(pool, 'p', { query: job.term }, job.actor)).data;
  } else if (job.kind === 'work' || job.kind === 'work-project') {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '3000ms'");
      if (job.kind === 'work') {
        await lockTaskReader(client, job.actor);
        rows = (await getMyTasks(client, job.actor, { scope: 'work', timezone: 'UTC', limit: 50 })).data;
      } else {
        const boardIds = await lockProjectBoardReadScope(client, job.project, job.actor);
        rows = (await getMyTasks(client, job.actor, { scope: 'work', projectId: job.project, timezone: 'UTC', limit: 50, authorizedBoardIds: boardIds })).data;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } else {
    rows = (await listNotifications(pool, job.actor)).data;
  }
  if (!rows.length) throw new Error('Empty fixture response: ' + job.kind);
}

export async function measure(jobs, run) {
  const start = performance.now();
  const samples = new Map();
  const requests = [];
  for (const job of jobs) {
    const due = start + job.time;
    while (due > performance.now()) await delay(Math.ceil(due - performance.now()));
    if (!samples.has(job.kind)) samples.set(job.kind, []);
    requests.push(run(job).then(() => samples.get(job.kind).push(performance.now() - due))
      .catch(error => { console.error(job.kind, error.code ?? error.name); }));
  }
  await Promise.all(requests);
  const seconds = (performance.now() - start) / 1000;
  let errors = jobs.length;
  for (const [kind, times] of samples) {
    times.sort((a,b) => a - b);
    errors -= times.length;
    const percentile = p => times.length ? Number(times[Math.ceil(times.length * p) - 1].toFixed(2)) : null;
    console.log({ kind, successes: times.length, p50ms: percentile(.50), p95ms: percentile(.95),
      p99ms: percentile(.99), completedPerSecond: Number((times.length / seconds).toFixed(2)) });
  }
  if (errors) throw new Error(`${errors} requests failed`);
}

async function runWorkload(pool) {
  await runMigrations(pool);
  await pool.query(seed);
  if (process.argv.includes('--explain')) {
    await printExplain(pool);
    return;
  }
  const jobs = workload(process.argv.includes('--combined'), { includeWork: true });
  for (const job of jobs.slice(0, 15)) await read(pool, job);
  await measure(jobs, job => read(pool, job));
}

async function runWithLoadDatabaseUrl(connectionString) {
  const schema = 'load_test_' + crypto.randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString, max: 1, ssl: false, connectionTimeoutMillis: 60_000 });
  const pool = new pg.Pool({ connectionString, max: 12, ssl: false, options: `-c search_path=${schema}`,
    statement_timeout: 60_000, connectionTimeoutMillis: 60_000 });
  let schemaCreated = false;
  let cleaning = false;
  async function cleanup() {
    if (cleaning) return;
    cleaning = true;
    await pool.end().catch(() => {});
    if (schemaCreated) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    }
    await admin.end().catch(() => {});
  }
  const interrupt = () => {
    void cleanup().finally(() => process.exit(1));
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await runWorkload(pool);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await cleanup();
  }
}

async function main() {
  const loadDatabaseUrl = checkLocal(process.argv.slice(2), process.env);
  if (loadDatabaseUrl) {
    await runWithLoadDatabaseUrl(loadDatabaseUrl);
    return;
  }
  const dir = mkdtempSync(join(process.cwd(), '.load-'));
  const pool = new pg.Pool({ host: dir, user: 'bench', database: 'postgres', port: 5432, max: 12,
    ssl: false, statement_timeout: 60_000, connectionTimeoutMillis: 60_000 });
  // A signal during the timed workload must also stop the private server.
  function cleanup() {
    if (existsSync(join(dir, 'postmaster.pid'))) {
      execFileSync('pg_ctl', ['-D', dir, '-m', 'fast', '-w', 'stop']);
    }
    rmSync(dir, { recursive: true });
  }
  const interrupt = () => {
    cleanup();
    process.exit(1);
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    if (Buffer.byteLength(join(dir, '.s.PGSQL.5432')) >= 104) {
      throw new Error('Use a shorter checkout path for the local Unix socket.');
    }
    execFileSync('initdb', ['-D', dir, '-U', 'bench', '--auth-local=trust', '--auth-host=reject', '--locale=C', '--encoding=UTF8']);
    // No TCP listener. The server resolves "." inside its private data directory.
    appendFileSync(join(dir, 'postgresql.conf'), "\nlisten_addresses = ''\nunix_socket_directories = '.'\n");
    execFileSync('pg_ctl', ['-D', dir, '-l', join(dir, 'server.log'), '-w', 'start']);
    await runWorkload(pool);
  } finally {
    try {
      await pool.end();
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      cleanup();
    }
  }
}

if (import.meta.main) await main();
