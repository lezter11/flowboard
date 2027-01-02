import type { Card } from '@flowboard/contracts';
import type { CardDraft } from './card-drafts.ts';

export type SavedField = 'repeat' | 'title' | 'description' | 'priority' | 'dueDate' | 'assigneeIds' | 'documentLinks';
/** The fields Save changes sends, in the order they appear on the card. Status is not one of them: it moves the card at once. */
const FIELDS: ReadonlyArray<[SavedField, string]> = [
  ['title', 'title'], ['priority', 'priority'], ['assigneeIds', 'assignees'], ['dueDate', 'due date'], ['repeat', 'repeat'], ['description', 'description'], ['documentLinks', 'links'],
];

export function unsavedFields(draft: CardDraft, base: CardDraft): Set<SavedField> {
  return new Set(FIELDS.filter(([field]) => JSON.stringify(draft[field]) !== JSON.stringify(base[field])).map(([field]) => field));
}

/** "title, priority and links" for the save bar. */
export function unsavedSummary(fields: ReadonlySet<SavedField>): string {
  const names = FIELDS.filter(([field]) => fields.has(field)).map(([, name]) => name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
}

export const PRIORITIES: ReadonlyArray<{ value: Card['priority']; label: string }> = [
  { value: 'none', label: 'None' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'urgent', label: 'Urgent' },
];

/** Plain text split around web addresses. Only http and https become links; punctuation that ends a sentence stays outside. */
export function textWithLinks(text: string): Array<{ text: string; href?: string }> {
  const parts: Array<{ text: string; href?: string }> = [];
  let at = 0;
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"']+/gi)) {
    let address = match[0].replace(/[.,;:!?…]+$/, '');
    // A closing bracket belongs to the address only when it was opened inside it.
    let extra = address.split(')').length - address.split('(').length;
    while (extra-- > 0 && address.endsWith(')')) address = address.slice(0, -1).replace(/[.,;:!?…]+$/, '');
    let href: string;
    try { href = new URL(address).href; } catch { continue; }
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    parts.push({ text: address, href });
    at = match.index + address.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** Long descriptions open folded, so comments stay within reach. */
export const isLongText = (text: string) => text.length > 900 || text.split('\n').length > 14;
