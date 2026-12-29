#!/usr/bin/env node
// Guided backup of one environment, with a real restore test.
//   node scripts/backup-database.mjs production db.PROJECT.supabase.co [--images]
// It asks for the database password without showing it, only reads from the database, saves one file on this computer,
// restores that file into a throwaway database in Docker and compares every table. --images also copies the pictures.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { databaseTls, dumpTls, untrusted, UNTRUSTED } from './lib/database-tls.mjs';
import { prompt } from './lib/hidden-prompt.mjs';

process.noDeprecation = true;
const TARGETS = {
  uat: { role: 'flowboard_uat_runtime', bucket: 'flowboard-images-uat' },
  production: { role: 'flowboard_prod_runtime', bucket: 'flowboard-images-prod' },
};
const [target, host] = process.argv.slice(2).filter((part) => !part.startsWith('--'));
const withImages = process.argv.includes('--images');
const local = /^127\.0\.0\.1:\d+$/.test(host ?? '');
if (!Object.hasOwn(TARGETS, target ?? '') || !(local || /^db\.[a-z0-9]+\.supabase\.co$/.test(host ?? ''))) {
  console.error('Use: node scripts/backup-database.mjs production db.PROJECT.supabase.co'); process.exit(2);
}
const { role, bucket } = TARGETS[target];
const other = Object.values(TARGETS).find((item) => item.role !== role).role;
const TEST_IMAGE = 'postgres:18-alpine';
const folder = process.env.FLOWBOARD_BACKUP_DIR ?? path.join(homedir(), 'Flowboard-backups');

/** Runs a program without a shell. Its messages are not shown, because they can name the server or login. */
function run(program, args, { env = {}, okCodes = [0], timeout = 30 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout });
    let out = ''; child.stdout.on('data', (chunk) => { if (out.length < 1e6) out += chunk; }); child.stderr.resume();
    child.on('error', () => reject(Object.assign(new Error('missing'), { code: `${program} could not start` })));
    child.on('close', (code) => (okCodes.includes(code) ? resolve(out.trim()) : reject(Object.assign(new Error('failed'), { code: `${program} ended with ${code}` }))));
  });
}
const count = async (client, schema, tables) => {
  const found = {};
  for (const name of tables) found[name] = Number((await client.query(`SELECT count(*) AS n FROM ${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(name)}`)).rows[0].n);
  return found;
};
class Stop extends Error {}

const terminal = prompt();
let client; let container; let part; let saved; let stage = 'starting';
try {
  let password = '';
  for (let tries = 0; !password && tries < 5; tries += 1) password = await terminal.ask(`Paste the ${target.toUpperCase()} database password (nothing will appear), then press Enter: `, true);
  if (!password) throw new Stop('no password was pasted.');
  if (/^postgres(ql)?:\/\//i.test(password)) throw new Stop('that is a connection string. Paste only the password.');
  const [server, port = '5432'] = host.split(':');
  const login = { host: server, port: Number(port), user: local ? process.env.FLOWBOARD_BACKUP_TEST_USER ?? 'postgres' : 'postgres', database: local ? process.env.FLOWBOARD_BACKUP_TEST_DATABASE ?? 'postgres' : 'postgres' };

  stage = 'connecting';
  client = new pg.Client({ ...login, password, connectionTimeoutMillis: 15_000, ...databaseTls(local) });
  client.on('error', () => {});
  await client.connect();
  stage = 'checking the database';
  const roles = (await client.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [[role, other]])).rows.map((row) => row.rolname);
  if (!roles.includes(role) || roles.includes(other)) throw new Stop(`this is not the ${target} database.`);
  const homes = (await client.query(`SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = 'schema_migrations' AND c.relkind = 'r'
    AND EXISTS (SELECT 1 FROM pg_class t WHERE t.relnamespace = n.oid AND t.relname = 'board_grants' AND t.relkind = 'r')`)).rows;
  if (homes.length !== 1) throw new Stop("Flowboard's tables were not found, or there is more than one copy.");
  const { schema } = homes[0];

  // One frozen, read-only view of the data: the file and the counts describe exactly the same moment.
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snapshot = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
  const tables = (await client.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY 1`, [schema])).rows.map((row) => row.name);
  const expected = await count(client, schema, tables);
  // A dump of one schema leaves extensions out, but Flowboard's search indexes need pg_trgm where production keeps it.
  const trgm = (await client.query(`SELECT n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm'`)).rows[0]?.schema;
  console.log(`\nConnected to ${target.toUpperCase()}. Found ${tables.length} tables. Saving...`);

  stage = 'saving the backup';
  await mkdir(folder, { recursive: true, mode: 0o700 }); await chmod(folder, 0o700);
  const name = `flowboard-${target}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
  saved = path.join(folder, `${name}.dump`); part = `${saved}.part`;
  await writeFile(part, '', { mode: 0o600 });
  await run('pg_dump', ['--format=custom', '--no-owner', '--no-acl', `--schema=${schema}`, `--snapshot=${snapshot}`, `--file=${part}`],
    { env: { PGHOST: login.host, PGPORT: String(login.port), PGUSER: login.user, PGDATABASE: login.database, PGPASSWORD: password, ...dumpTls(local), PGCONNECT_TIMEOUT: '15' } });
  await rename(part, saved); part = undefined;
  const hash = createHash('sha256'); for await (const chunk of createReadStream(saved)) hash.update(chunk);
  console.log(`Saved: ${saved} (${Math.max(1, Math.round((await stat(saved)).size / 1024))} KB)`);

  let pictures = 'not copied (add --images)';
  if (withImages) {
    stage = 'copying the pictures';
    const wanted = (await client.query(`SELECT DISTINCT storage_key AS key FROM ${pg.escapeIdentifier(schema)}.card_images`)).rows.map((row) => row.key);
    const shelf = path.join(folder, `images-${target}`); let failed = 0; let done = 0;
    const queue = [...wanted];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
        const file = path.resolve(shelf, key);
        if (!file.startsWith(shelf + path.sep)) { failed += 1; continue; }
        if (await stat(file).catch(() => null)) { done += 1; continue; }
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        try { await run('npx', ['wrangler', 'r2', 'object', 'get', `${bucket}/${key}`, `--file=${file}.part`, '--remote'], { timeout: 120_000 }); await rename(`${file}.part`, file); await chmod(file, 0o600); done += 1; }
        catch { failed += 1; await rm(`${file}.part`, { force: true }); }
      }
    }));
    pictures = failed ? `${done} of ${wanted.length} copied` : `all ${wanted.length} copied`;
  }
  await client.query('ROLLBACK'); await client.end(); client = undefined;

  stage = 'testing the restore';
  let verdict;
  try {
    // The copy lives in memory, answers only this computer, and is removed at the end.
    container = await run('docker', ['run', '-d', '--rm', '--tmpfs', '/var/lib/postgresql', '-e', 'POSTGRES_PASSWORD=restore-test', '-p', '127.0.0.1::5432', '-v', `${saved}:/backup.dump:ro`, TEST_IMAGE]);
    const mapped = Number((await run('docker', ['port', container, '5432/tcp'])).split(':').at(-1));
    let ready;
    for (let tries = 0; tries < 60 && !ready; tries += 1) {
      const probe = new pg.Client({ host: '127.0.0.1', port: mapped, user: 'postgres', password: 'restore-test', database: 'postgres', connectionTimeoutMillis: 1000 });
      probe.on('error', () => {});
      try { await probe.connect(); ready = probe; } catch { await probe.end().catch(() => {}); await new Promise((resolve) => setTimeout(resolve, 500)); }
    }
    if (!ready) throw new Error('not ready');
    if (trgm) await ready.query(`CREATE SCHEMA IF NOT EXISTS ${pg.escapeIdentifier(trgm)}; CREATE EXTENSION pg_trgm SCHEMA ${pg.escapeIdentifier(trgm)}`);
    // Every Flowboard schema except "public" is created by the file itself.
    await run('docker', ['exec', container, 'pg_restore', '-U', 'postgres', '-d', 'postgres', '--no-owner', '--no-acl', ...(schema === 'public' ? ['--clean', '--if-exists'] : []), '--exit-on-error', '/backup.dump']);
    const restored = await count(ready, schema, tables); await ready.end();
    const wrong = tables.filter((table) => restored[table] !== expected[table]);
    verdict = wrong.length ? `CHECK: these tables did not match after the restore: ${wrong.join(', ')}` : `OK: restored into a test database. All ${tables.length} tables match, row for row count.`;
  } catch (error) {
    verdict = `CHECK: the file was saved, but the restore was NOT tested (${error?.code ?? 'test database did not start'}). Start Docker and run this again.`;
  }
  const tested = verdict.startsWith('OK');
  await writeFile(path.join(folder, `${name}.json`), JSON.stringify({ target, takenAt: new Date().toISOString(), schema, sha256: hash.digest('hex'), restoreTested: tested, searchExtensionSchema: trgm ?? null, pictures, rows: expected }, null, 2) + '\n', { mode: 0o600 });
  console.log(`${verdict}\n${/ of /.test(pictures) ? 'CHECK' : withImages ? 'OK' : 'NOTE'}: pictures ${pictures}.`);
  console.log('\nThe file holds real customer data. Keep it on this computer or in a private, encrypted place.\nTell Claude what the CHECK or OK lines say; they contain no secrets.');
  if (!tested || / of /.test(pictures)) process.exitCode = 1;
} catch (error) {
  const hint = untrusted(error) ? UNTRUSTED : { '28P01': 'the password was not accepted.', ENOTFOUND: 'the address was not found.', EHOSTUNREACH: 'the database could not be reached from this network.', ENETUNREACH: 'the database could not be reached from this network.' }[error?.code];
  console.error(`\nStopped while ${stage}: ${error instanceof Stop ? error.message : hint ?? error?.code ?? 'unknown problem'}\nThe database was only read, never changed.`);
  process.exitCode = 1;
} finally {
  terminal.close();
  if (part) await rm(part, { force: true });
  if (container) await run('docker', ['rm', '-f', container]).catch(() => {});
  await client?.end().catch(() => {});
}
