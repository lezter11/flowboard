/**
 * Checklists live inside a card's description as plain lines: "- [ ] item" and "- [x] item". Everything here works on exact positions
 * in that text, so ticking or editing one item leaves every other character as it was (line endings and spacing included).
 * The API counts the same lines for the board card (apps/api/src/services/checklist-sql.ts); keep the two rules equal.
 */
export interface ChecklistItem {
  /** Order in the description, from 0. */
  index: number;
  /** The whole line without its line ending: [start, end). */
  start: number;
  end: number;
  /** Position of the character between the brackets. */
  mark: number;
  /** The words after the box, without spaces around them: [textStart, textEnd). */
  textStart: number;
  textEnd: number;
  text: string;
  done: boolean;
  /** Nesting level for display, 0 to 4. Two spaces or one tab make a level. */
  level: number;
}
export type DescriptionPart = { kind: 'text'; start: number; end: number; text: string } | { kind: 'items'; items: ChecklistItem[] };

export const MAX_DESCRIPTION = 20_000;
const ITEM = /^([ \t]*)[-*+][ \t]+\[([ xX])\][ \t]+(?=[^ \t\r])/;
/** Opens or closes a block of code. An unclosed block runs to the end, as in Markdown. */
const FENCE = /^[ \t]*```[^`]*$/;

const levelOf = (indent: string) => Math.min(4, Math.floor([...indent].reduce((width, char) => width + (char === '\t' ? 2 : 1), 0) / 2));

/** The start of every line and where its text ends. Lines end with \n; a \r before it belongs to the line ending. */
function* linesOf(text: string): Generator<{ start: number; end: number; next: number }> {
  let start = 0;
  while (start <= text.length) {
    const at = text.indexOf('\n', start);
    const stop = at < 0 ? text.length : at;
    const end = at > start && text[at - 1] === '\r' ? at - 1 : stop;
    yield { start, end, next: at < 0 ? text.length : at + 1 };
    if (at < 0) return;
    start = at + 1;
  }
}

export function checklistItems(text: string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  if (!text.includes('[')) return items;
  let code = false;
  for (const { start, end } of linesOf(text)) {
    const line = text.slice(start, end);
    if (FENCE.test(line)) { code = !code; continue; }
    const match = code ? null : ITEM.exec(line);
    if (!match) continue;
    const textStart = start + match[0].length;
    const words = text.slice(textStart, end).replace(/[ \t\r]+$/, '');
    items.push({
      index: items.length, start, end, mark: start + line.indexOf('[') + 1, textStart, textEnd: textStart + words.length,
      text: words, done: match[2] !== ' ', level: levelOf(match[1]!),
    });
  }
  return items;
}

export function checklistCount(items: readonly ChecklistItem[]) {
  return { done: items.filter((item) => item.done).length, total: items.length };
}

/** The description as it is read: runs of items, and the text between them without the line break that separates the two. */
export function descriptionParts(text: string): DescriptionPart[] {
  const parts: DescriptionPart[] = [];
  let from = 0;
  const addText = (to: number) => {
    const body = text.slice(from, to);
    if (body.trim()) parts.push({ kind: 'text', start: from, end: to, text: body.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd() });
  };
  for (const item of checklistItems(text)) {
    const last = parts.at(-1);
    if (last?.kind === 'items' && !text.slice(from, item.start).trim()) last.items.push(item);
    else { addText(item.start); parts.push({ kind: 'items', items: [item] }); }
    from = item.end;
  }
  addText(text.length);
  return parts;
}

const replace = (text: string, from: number, to: number, value: string) => text.slice(0, from) + value + text.slice(to);
/** An item is one line. */
export const itemText = (value: string) => value.replace(/\s+/g, ' ').trim();
const itemAt = (text: string, index: number) => checklistItems(text)[index];

/** Where an item is now: the same place if its words still match, else the one item with those words, else nowhere. */
export function findItem(items: readonly ChecklistItem[], was: { index: number; text: string }): number | null {
  if (items[was.index]?.text === was.text) return was.index;
  const same = items.filter((item) => item.text === was.text);
  return same.length === 1 ? same[0]!.index : null;
}

export function setItemDone(text: string, index: number, done: boolean): string {
  const item = itemAt(text, index);
  return !item || item.done === done ? text : replace(text, item.mark, item.mark + 1, done ? 'x' : ' ');
}

/** Empty words change nothing: removing an item is a separate step. */
export function setItemText(text: string, index: number, value: string): string {
  const item = itemAt(text, index);
  const words = itemText(value);
  return !item || !words || words === itemText(item.text) ? text : replace(text, item.textStart, item.textEnd, words);
}

export function removeItem(text: string, index: number): string {
  const item = itemAt(text, index);
  if (!item) return text;
  if (item.end < text.length) return replace(text, item.start, text.indexOf('\n', item.end) + 1, '');
  // The last line has no line ending of its own, so the one before it goes.
  const before = text.slice(0, item.start);
  return before.replace(/\r?\n$/, '');
}

/** Adds an item after the last one, with the same bullet and indent. The first item starts below the text. */
export function addItem(text: string, value: string): string {
  const words = itemText(value);
  if (!words) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const last = checklistItems(text).at(-1);
  if (last) {
    const lead = text.slice(last.start, last.mark - 1);
    return replace(text, last.end, last.end, `${eol}${lead}[ ] ${words}`);
  }
  // Below a block of code that was never closed, a new line would count as code: close it first.
  let fences = 0;
  for (const { start, end } of linesOf(text)) if (FENCE.test(text.slice(start, end))) fences += 1;
  const closed = fences % 2 ? `${text}${text.endsWith('\n') ? '' : eol}\`\`\`` : text;
  const gap = !closed.trim() ? '' : /\n[ \t]*\r?\n$/.test(closed) ? '' : closed.endsWith('\n') ? eol : eol + eol;
  return `${closed}${gap}- [ ] ${words}`;
}
