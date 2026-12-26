#!/usr/bin/env node
// Guided database upgrade for one environment. Run it yourself: node scripts/upgrade-database.mjs uat [db.PROJECT.supabase.co]
// With the database address (which is not a secret) it asks for the password only.
// It asks for the migration connection string without showing it, never stores or prints it, checks that it is the
// environment you named, lists what is missing, and changes nothing until you type yes.
import { readFile, readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import pg from 'pg';
import { databaseTls, untrusted, UNTRUSTED } from './lib/database-tls.mjs';
import { runMigrations } from '../apps/api/src/adapters/migrations.ts';

process.noDeprecation = true; // The pg driver's advice to developers would only confuse the person running this.
const ROLES = { uat: 'flowboard_uat_runtime', production: 'flowboard_prod_runtime' };
const target = process.argv[2];
if (!Object.hasOwn(ROLES, target ?? '')) { console.error('Say which database: node scripts/upgrade-database.mjs uat'); process.exit(2); }
const role = ROLES[target];
const host = process.argv[3];
if (host !== undefined && !/^db\.[a-z0-9]+\.supabase\.co$/.test(host)) { console.error('The address should look like db.PROJECT.supabase.co'); process.exit(2); }
const other = Object.values(ROLES).find((name) => name !== role);

let hidden = false;
const output = new Writable({ write(chunk, _encoding, done) { if (!hidden) process.stdout.write(chunk); done(); } });
const lines = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
const queue = []; const waiting = [];
lines.on('line', (line) => (waiting.length ? waiting.shift()(line) : queue.push(line)));
lines.on('close', () => { while (waiting.length) waiting.shift()(''); });
const ask = async (question, secret = false) => {
  process.stdout.write(question); hidden = secret;
  const answer = await new Promise((resolve) => (queue.length ? resolve(queue.shift()) : waiting.push(resolve)));
  hidden = false; if (secret) process.stdout.write('\n');
  return answer.trim();
};
const stop = (message) => { console.error(`\nStopped: ${message}\nNothing was changed.`); process.exit(1); };

// Some terminals wrap a paste in invisible marks, and copied values often carry quotes.
const clean = (value) => value.replace(/\u001b?\[20[01]~/g, '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
const BLANK = /\[YOUR-(?:DATABASE-)?PASSWORD\]/i;
let text = '';
if (host) {
  for (let tries = 1; !text; tries += 1) {
    text = clean(await ask(`Paste the ${target.toUpperCase()} database password (nothing will appear), then press Enter: `, true));
    if (!text && tries === 5) stop('no password was pasted.');
    console.log(text ? 'Got it. Connecting...' : 'Nothing was pasted. Try again.');
  }
  if (BLANK.test(text)) stop('that is the connection string without its password. Run this again and paste only the password.');
  if (!/^postgres(ql)?:\/\//i.test(text)) text = `postgresql://postgres:${encodeURIComponent(text)}@${host}:5432/postgres`;
} else for (let tries = 1; ; tries += 1) {
  text = clean(await ask(`Paste the ${target.toUpperCase()} migration connection string (it stays hidden), then press Enter: `, true)).replace(/^["']|["']$/g, '');
  if (/^postgres(ql)?:\/\/\S+@\S+$/i.test(text)) break;
  if (tries === 5) stop('no full connection string was pasted.');
  // Say what is wrong without repeating any of it.
  console.log(!text ? 'Nothing was pasted. Try again.' : /^postgres/i.test(text) ? 'That looks cut off. Copy the whole line from Supabase and try again.' : 'That does not start with postgresql://. In Supabase, copy the line under Session pooler and try again.');
}
// Supabase copies the string without the password. Ask for it separately and encode it, so special characters are safe.
if (BLANK.test(text)) {
  const password = clean(await ask('Now paste the database password (it stays hidden too), then press Enter: ', true));
  if (!password) stop('no password was entered.');
  text = text.replace(BLANK, () => encodeURIComponent(password));
}
let url;
try { url = new URL(text); } catch { stop('that is not a complete connection string. If the password has special characters, copy it again from Supabase.'); }
if (!['postgres:', 'postgresql:'].includes(url.protocol)) stop('it should start with postgresql://');
if (url.port === '6543') stop('this is the transaction pooler. In Supabase choose "Session pooler" or "Direct connection" (port 5432).');
const local = ['localhost', '127.0.0.1'].includes(url.hostname);
url.search = '';
// Supabase signs with its own certificate authority, so the server is checked against that one.
const settings = { connectionString: url.href, connectionTimeoutMillis: 15_000, ...databaseTls(local) };
let pool = new pg.Pool({ ...settings, max: 1 });
pool.on('error', () => {});
const rows = async (sql, values) => (await pool.query(sql, values)).rows;
let changed = false; let stage = 'connecting';
try {
  const roles = (await rows('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [[role, other]])).map((row) => row.rolname);
  stage = 'checking the database';
  if (!roles.includes(role) || roles.includes(other)) stop(`this is not the ${target} database (its app login ${role} was not found here).`);
  const [{ current_user: me }] = await rows('SELECT current_user');
  if (me === role) stop('this is the app login. Use the login that owns the tables.');
  // Flowboard's tables may live in a schema of their own. Find it instead of assuming "public".
  const homes = await rows(`SELECT n.nspname AS schema, pg_get_userbyid(c.relowner) AS owner, pg_has_role(current_user, c.relowner, 'MEMBER') AS member
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = 'schema_migrations' AND c.relkind = 'r'
      AND EXISTS (SELECT 1 FROM pg_class t WHERE t.relnamespace = n.oid AND t.relname = 'board_grants' AND t.relkind = 'r')`);
  if (homes.length !== 1) stop(homes.length ? 'more than one copy of Flowboard is in this database.' : 'Flowboard\'s tables were not found in this database.');
  const [{ schema, owner, member }] = homes;
  if (!member) stop(`the tables belong to "${owner}", and this login (${me}) may not act for it.`);
  // From here on, work in that schema as the owner, so new tables match the existing ones.
  await pool.end();
  pool = new pg.Pool({ ...settings, max: 2 });
  pool.on('error', () => {});
  pool.on('connect', (client) => {
    // One call: the client runs a second one only after the first, and warns about it.
    void client.query(`SET search_path TO ${pg.escapeIdentifier(schema)}${owner === me ? '' : `; SET ROLE ${pg.escapeIdentifier(owner)}`}`).catch(() => {});
  });
  const [now] = await rows('SELECT current_schema() AS schema, current_user AS who');
  if (now.schema !== schema || now.who !== owner) stop('could not switch to Flowboard\'s own tables.');
  stage = 'reading what is installed';
  const done = new Set((await rows('SELECT version FROM schema_migrations')).map((row) => row.version));
  const missing = (await readdir(new URL('../database/migrations/', import.meta.url))).filter((name) => /^\d{4}_.*\.sql$/.test(name) && !done.has(name.slice(0, 4))).sort();
  // Look tables up by their id: a name check would also be tried on system tables.
  const TABLES = `FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${pg.escapeLiteral(schema)} AND c.relkind = 'r'`;
  const unusable = async () => (await rows(`SELECT c.relname AS name ${TABLES} AND c.relname <> 'schema_migrations'
    AND NOT (has_table_privilege($1, c.oid, 'SELECT') AND has_table_privilege($1, c.oid, 'INSERT') AND has_table_privilege($1, c.oid, 'UPDATE') AND has_table_privilege($1, c.oid, 'DELETE')) ORDER BY 1`, [role])).map((row) => row.name);
  const listed = async () => (await rows(`SELECT c.relname AS name ${TABLES}`)).map((row) => row.name);
  const before = new Set(await listed());
  console.log(`\nConnected to ${target.toUpperCase()}. Password accepted. Found Flowboard's tables.`);
  console.log(missing.length ? `Upgrades to run:\n${missing.map((name) => `  ${name}`).join('\n')}` : 'No upgrades are missing. Only the permissions will be checked.');
  if ((await ask(`\nType yes to continue: `)).toLowerCase() !== 'yes') stop('you did not type yes.');
  stage = 'upgrading';
  if (missing.length) {
    const result = await runMigrations(pool); changed = result.applied.length > 0;
    for (const item of result.applied) console.log(`Done: ${item.name}`);
  }
  stage = 'setting permissions';
  // New tables, and any left without permissions by an interrupted run.
  const needs = new Set([...(await listed()).filter((name) => !before.has(name)), ...await unusable()]);
  for (const name of needs) {
    const id = pg.escapeIdentifier(name);
    // The same rights the app login already has on its other tables, and nothing for Supabase's public web logins.
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${pg.escapeIdentifier(schema)}.${id} TO ${pg.escapeIdentifier(role)}`);
    for (const { rolname } of await rows(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`)) await pool.query(`REVOKE ALL ON TABLE ${pg.escapeIdentifier(schema)}.${id} FROM ${pg.escapeIdentifier(rolname)}`);
  }
  if (needs.size) console.log(`Permissions set on: ${[...needs].join(', ')}`);
  const blocked = await unusable();
  const open = (await rows(`SELECT DISTINCT c.relname AS name ${TABLES} AND NOT c.relrowsecurity AND EXISTS (
    SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated') AND has_schema_privilege(r.oid, n.oid, 'USAGE') AND has_table_privilege(r.oid, c.oid, 'SELECT')) ORDER BY 1`)).map((row) => row.name);
  console.log(blocked.length ? `CHECK: the app cannot use ${blocked.join(', ')}` : 'OK: the app can use every table.');
  console.log(open.length ? `CHECK: ${open.length} tables may be readable through Supabase's public web API: ${open.join(', ')}` : 'OK: no table is open to Supabase\'s public web API.');
  console.log('\nFinished. You can close this window. Tell Claude what the CHECK or OK lines say; they contain no secrets.');
} catch (error) {
  // Driver messages can include the address or login, so show only the kind of problem.
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN';
  const hint = untrusted(error) ? UNTRUSTED : { '28P01': 'the password was not accepted.', ENOTFOUND: 'the address was not found. On a home network, use "Session pooler" instead of "Direct connection".', EHOSTUNREACH: 'use "Session pooler" instead of "Direct connection".', ENETUNREACH: 'use "Session pooler" instead of "Direct connection".' }[code];
  console.error(`\nIt did not finish while ${stage} (${code})${hint ? `: ${hint}` : '.'}\n${changed ? 'The upgrade itself was saved; only the permission step is left. Run this command again.' : 'A failed upgrade is undone by the database, so it is safe to run this command again.'}`);
  process.exitCode = 1;
} finally { lines.close(); await pool.end().catch(() => {}); }
