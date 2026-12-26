/**
 * What a list looks like the moment someone clicks, before the server answers. The caller puts the old value back if the
 * server refuses, and always reads the list again afterwards, so the server stays the one that decides.
 */
export interface ReadPages<T> { pages: Array<{ data: T[] }>; pageParams: unknown[] }

/** Marks one notification (or all of them) read. */
export function withRead<T extends { id: string; read: boolean }>(feed: ReadPages<T> | undefined, id: string | null): ReadPages<T> | undefined {
  return feed && { ...feed, pages: feed.pages.map((page) => ({ ...page, data: page.data.map((item) => (item.read || (id !== null && item.id !== id) ? item : { ...item, read: true })) })) };
}

export function withRole<T extends { id: string; userId?: string | null; role: string }>(members: T[] | undefined, userId: string, role: T['role']): T[] | undefined {
  return members?.map((member) => ((member.userId ?? member.id) === userId ? { ...member, role } : member));
}

export function withGrant<G extends { userId: string }, A extends { grants: G[] }>(access: A | undefined, userId: string, allow: boolean, granted: G): A | undefined {
  if (!access) return access;
  const others = access.grants.filter((grant) => grant.userId !== userId);
  return { ...access, grants: allow ? [...others, granted] : others };
}
