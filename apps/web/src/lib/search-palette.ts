import type { CardSummary, SessionProjectSummary } from '@flowboard/contracts';

/** The sidebar's Search row (and anything else) opens the palette with this window event. */
export const OPEN_SEARCH_EVENT = 'flowboard:open-search';
/** Cards are searched project by project, one request each. Never more than this many projects per step. */
export const PROJECTS_PER_STEP = 5;
/** The server returns this many matches per project; the best few are shown. */
export const MATCHES_PER_PROJECT = 20;
export const SHOWN_PER_PROJECT = 6;
export const MIN_CARD_QUERY = 2;
/** Finding a card by its ID reads board lists page by page, so it gets a fixed budget. */
export const KEY_LOOKUP_REQUESTS = 8;

interface KeyPress { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean }

/** Cmd+K on a Mac, Ctrl+K elsewhere (on a Mac, Ctrl+K deletes to the end of the line). Never while an input method is composing. */
export function isSearchShortcut(event: KeyPress, mac: boolean): boolean {
  if (event.isComposing || event.keyCode === 229 || event.repeat || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === 'k' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
}

/** Open the palette, close it, leave the key alone, or say why it stays shut. An open dialog always keeps the screen. */
export function paletteGate(now: { open: boolean; dialogOpen: boolean; drawerOpen: boolean; unsaved: boolean }): 'close' | 'open' | 'ignore' | 'unsaved' {
  if (now.open) return 'close';
  if (now.dialogOpen) return 'ignore';
  return now.drawerOpen && now.unsaved ? 'unsaved' : 'open';
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();

/** 0 = no match. Every word must appear; a match at the start of the name, then at the start of a word, ranks higher. */
export function matchScore(name: string, query: string): number {
  const text = plain(name);
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  let score = 0;
  for (const word of words) {
    const at = text.indexOf(word);
    if (at < 0) return 0;
    const wordStart = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(word)}`, 'u').test(text);
    score += at === 0 ? 4 : wordStart ? 2 : 1;
  }
  return score / words.length + (text === words.join(' ') ? 1 : 0);
}

export function rankByName<T>(items: readonly T[], query: string, name: (item: T) => string): Array<{ item: T; score: number }> {
  return items.map((item) => ({ item, score: matchScore(name(item), query) })).filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || (query.trim() ? name(a.item).localeCompare(name(b.item)) : 0));
}

/** WEB-101 in any letter case; null for ordinary words. */
export function cardKeyOf(query: string): string | null {
  const text = query.trim();
  return /^[a-z][a-z0-9]{0,15}-\d{1,9}$/i.test(text) ? text.toUpperCase() : null;
}

/** Open projects in the order cards are searched: the one on screen, then the last one used, then the rest by name. */
export function searchOrder<T extends Pick<SessionProjectSummary, 'id' | 'name' | 'isArchived'>>(projects: readonly T[], firstIds: ReadonlyArray<string | null | undefined>): T[] {
  const rank = (project: T) => { const at = firstIds.indexOf(project.id); return at < 0 ? firstIds.length : at; };
  return projects.filter((project) => !project.isArchived).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Title matches before description-only matches; the server order (board position) decides the rest. */
export function bestCards(cards: readonly CardSummary[], query: string, limit = SHOWN_PER_PROJECT): CardSummary[] {
  return cards.map((card, at) => ({ card, at, score: matchScore(card.title, query) }))
    .sort((a, b) => b.score - a.score || a.at - b.at).slice(0, limit).map((entry) => entry.card);
}

export function listNames(names: readonly string[], max = 3): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length > max) return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Says exactly what was searched, so an empty list is never read as "this card does not exist". */
export function describeScope(scope: { searched: readonly string[]; failed: readonly string[]; remaining: number }): string {
  const parts: string[] = [];
  if (scope.searched.length) parts.push(`Searched card titles and descriptions on the boards you can open in ${listNames(scope.searched)}.`);
  if (scope.failed.length) parts.push(`Couldn’t search ${listNames(scope.failed)}.`);
  if (scope.remaining > 0) parts.push(`${scope.remaining} more ${scope.remaining === 1 ? 'project' : 'projects'} not searched yet.`);
  return parts.join(' ');
}

export function describeKeyLookup(lookup: { key: string; boards: readonly string[]; cards: number; complete: boolean; found: boolean }): string {
  const where = `${lookup.cards} ${lookup.cards === 1 ? 'card' : 'cards'} on ${listNames(lookup.boards) || 'this project'}`;
  if (lookup.found) return `Found ${lookup.key} after checking ${where}.`;
  return lookup.complete ? `${lookup.key} is not among the ${where}.` : `Checked ${where} for ${lookup.key}, but not every card. Try the card’s title.`;
}

export interface KeyLookupPage { data: CardSummary[]; nextCursor: string | null }
export interface KeyLookupResult { card: CardSummary | null; boards: string[]; cards: number; complete: boolean }

/** Reads board lists in order until the card ID turns up or the budget is spent. The API cannot search by card ID yet. */
export async function findCardByKey(
  key: string,
  boards: ReadonlyArray<{ id: string; name: string }>,
  read: (boardId: string, cursor: string | undefined) => Promise<KeyLookupPage>,
  budget = KEY_LOOKUP_REQUESTS,
): Promise<KeyLookupResult> {
  const result: KeyLookupResult = { card: null, boards: [], cards: 0, complete: false };
  for (const board of boards) {
    let cursor: string | undefined;
    do {
      if (budget <= 0) return result;
      budget -= 1;
      const page = await read(board.id, cursor);
      if (!result.boards.includes(board.name)) result.boards.push(board.name);
      result.cards += page.data.length;
      const card = page.data.find((candidate) => candidate.key?.toUpperCase() === key);
      if (card) return { ...result, card };
      if (page.nextCursor === cursor) return result;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  return { ...result, complete: true };
}

/** Split a name around the first match of each word so the letters that matched can be shown in bold. */
export function highlightParts(text: string, query: string): Array<{ text: string; hit: boolean }> {
  const words = query.trim().split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (!words.length) return [{ text, hit: false }];
  return text.split(new RegExp(`(${words.join('|')})`, 'giu')).map((part, at) => ({ text: part, hit: at % 2 === 1 })).filter((part) => part.text);
}
