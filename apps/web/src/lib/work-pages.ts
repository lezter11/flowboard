import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api.ts';

export function isStaleWorkPage(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === 'STALE_CURSOR';
}

// Other project and priority filters may also contain titles from a revoked board.
// Drop cached pages for every filter and reload only the active view from the start.
export function resetWorkPages(client: QueryClient) {
  return client.resetQueries({ queryKey: ['my-tasks'] });
}

// When access is refused (401/403/404), drop other cached filters immediately
// without refetching the active refused query in a loop.
export function clearOtherWorkPages(client: QueryClient, activeKey: readonly unknown[]) {
  const active = JSON.stringify(activeKey);
  client.removeQueries({
    queryKey: ['my-tasks'],
    predicate: query => JSON.stringify(query.queryKey) !== active,
  });
}
