import { AsyncLocalStorage } from 'node:async_hooks';

// Worker requests and scheduled jobs opt in with the env object their isolate was given. A different env never
// shares an answer, and nothing is kept once it is gone. Never retain a client, promise or failed probe.
const environments = new AsyncLocalStorage<object>();
const positives = new WeakMap<object, Set<string>>();

export function withSchemaCache<T>(env: object, run: () => T): T {
  return environments.run(env, run);
}

export function invalidateSchemaOnError(error: Error) {
  if (!('code' in error) || !['42501', '42P01', '42703'].includes(String(error.code))) return;
  const env = environments.getStore();
  if (env) positives.delete(env);
}

/** Remembers a yes until a grant, table or column fails. A no is asked again, so a migration takes effect without a deploy. */
export async function schemaReady(check: string, probe: () => Promise<boolean>): Promise<boolean> {
  const env = environments.getStore();
  if (!env) return probe();
  if (positives.get(env)?.has(check)) return true;
  const ready = await probe();
  if (ready) positives.set(env, (positives.get(env) ?? new Set()).add(check));
  return ready;
}
