// Opens one environment's database for a guided command: asks for the password without showing it, checks that it is the
// environment that was named, and works in Flowboard's own schema as the owner of its tables.
import pg from 'pg';
import { databaseTls, untrusted, UNTRUSTED } from './database-tls.mjs';

const ROLES = { uat: 'flowboard_uat_runtime', production: 'flowboard_prod_runtime' };
export class Stop extends Error {}
export const validTarget = (target, host) => Object.hasOwn(ROLES, target ?? '') && /^(db\.[a-z0-9]+\.supabase\.co|127\.0\.0\.1:\d+)$/.test(host ?? '');

export async function openDatabase(target, host, ask) {
  const [server, port = '5432'] = host.split(':'); const local = server === '127.0.0.1';
  let password = '';
  for (let tries = 0; !password && tries < 5; tries += 1) password = await ask(`Paste the ${target.toUpperCase()} database password (nothing will appear), then press Enter: `, true);
  if (!password) throw new Stop('no password was pasted.');
  if (/^postgres(ql)?:\/\//i.test(password)) throw new Stop('that is a connection string. Paste only the password.');
  const client = new pg.Client({ host: server, port: Number(port), user: 'postgres', database: 'postgres', password, connectionTimeoutMillis: 15_000, ...databaseTls(local) });
  client.on('error', () => {});
  try {
    await client.connect();
    const role = ROLES[target]; const other = Object.values(ROLES).find((name) => name !== role);
    const roles = (await client.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [[role, other]])).rows.map((row) => row.rolname);
    if (!roles.includes(role) || roles.includes(other)) throw new Stop(`this is not the ${target} database.`);
    const homes = (await client.query(`SELECT n.nspname AS schema, pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = 'schema_migrations' AND c.relkind = 'r'
      AND EXISTS (SELECT 1 FROM pg_class t WHERE t.relnamespace = n.oid AND t.relname = 'board_grants' AND t.relkind = 'r')`)).rows;
    if (homes.length !== 1) throw new Stop("Flowboard's tables were not found, or there is more than one copy.");
    await client.query(`SET search_path TO ${pg.escapeIdentifier(homes[0].schema)}`);
    await client.query(`SET ROLE ${pg.escapeIdentifier(homes[0].owner)}`);
    return client;
  } catch (error) { await client.end().catch(() => {}); throw error; }
}

/** What went wrong in plain words. Driver messages can name the server or login, so they are never shown. */
export const explain = (error) => (error instanceof Stop ? error.message : untrusted(error) ? UNTRUSTED : { '40P01': 'people were using the same records. Run the command again.', '28P01': 'the password was not accepted.', ENOTFOUND: 'the address was not found.', EHOSTUNREACH: 'the database could not be reached from this network.', ENETUNREACH: 'the database could not be reached from this network.' }[error?.code] ?? `something went wrong (${error?.code ?? 'unknown'}).`);
