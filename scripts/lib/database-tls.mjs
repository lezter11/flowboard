// A password is sent only to a server that proves it is Supabase. The two public root certificates come from Supabase's own
// command line tool (github.com/supabase/cli, prod-ca-2021 and prod-ca-2025) and end in 2031 and 2035. They are not secret.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CA_FILE = fileURLToPath(new URL('./supabase-ca.pem', import.meta.url));
/** Settings for a pg client. A local test database has no certificate. */
export const databaseTls = (local) => (local ? {} : { ssl: { ca: readFileSync(CA_FILE, 'utf8'), rejectUnauthorized: true } });
/** The same rule for pg_dump. */
export const dumpTls = (local) => (local ? { PGSSLMODE: 'disable' } : { PGSSLMODE: 'verify-full', PGSSLROOTCERT: CA_FILE });
/** True when the server could not prove who it is. Nothing was sent to it. */
export const untrusted = (error) => /^(SELF_SIGNED|DEPTH_ZERO|UNABLE_TO|CERT_|ERR_TLS_CERT)/.test(error?.code ?? '');
export const UNTRUSTED = "the server could not prove it is Supabase, so the password was not sent. Try another network. If it happens again, stop and ask for help.";
