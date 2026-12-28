import type { QueryClient } from '@tanstack/react-query';
import type { GithubConnection, GithubDeliveryResult, GithubIntegration, PullRequestState } from '@flowboard/contracts';
import { githubRepositorySchema } from '@flowboard/contracts';

export const PULL_REQUEST_LABEL: Record<PullRequestState, string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

/** What the last message from GitHub did, in words that say what to do next. */
export const DELIVERY_TEXT: Record<GithubDeliveryResult, string> = {
  ping: 'GitHub reached Flowboard. Now open a pull request with a card key in it.',
  updated: 'A pull request was matched to a card.',
  no_card: 'A pull request arrived without the key of an open card, so nothing changed.',
  repository_not_listed: 'A pull request came from a repository that is not on your list, so it was skipped.',
  public_fork: 'A pull request came from a fork of a public repository, so it was skipped. Anyone can open one of those.',
  project_archived: 'A pull request arrived while the project was archived, so it was skipped.',
};

/** One owner/name per line; commas and pasted github.com addresses work too. */
export function readRepositories(text: string): { repositories: string[]; problem: string | null } {
  const names = [...new Set(text.split(/[\s,]+/).filter(Boolean)
    .map((part) => part.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()))];
  const wrong = names.find((name) => !githubRepositorySchema.safeParse(name).success);
  if (wrong !== undefined) return { repositories: [], problem: `“${wrong.length > 60 ? `${wrong.slice(0, 59)}…` : wrong}” is not a repository. Write it as owner/name.` };
  if (names.length > 20) return { repositories: [], problem: 'List up to 20 repositories.' };
  return { repositories: names, problem: null };
}

/** Which connection and version a secret on screen belongs to. */
export type ShownSecret = Pick<GithubConnection, 'id' | 'version'>;

/** True once the server is known to be past the secret on screen. An answer from before it does not count. */
export const secretReplaced = (shown: ShownSecret, now: ShownSecret | null): boolean =>
  now === null || now.id !== shown.id || now.version > shown.version;

/** Runs a command that returns a new secret, and keeps refreshes that started before or during it from undoing it. */
export async function withNewSecret<T extends { connection: GithubConnection }>(client: QueryClient, queryKey: readonly unknown[], load: () => Promise<T>): Promise<T> {
  await client.cancelQueries({ queryKey });
  const data = await load();
  await client.cancelQueries({ queryKey });
  client.setQueryData<GithubIntegration>(queryKey, (previous) => ({ ...previous, available: true, connection: data.connection }));
  return data;
}
