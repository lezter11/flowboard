import { z } from 'zod';
import { CARD_PRIORITIES } from '@flowboard/contracts';
import type { Filters } from './board-model';

export const MAX_SAVED_BOARD_VIEWS = 12;
export const MAX_VIEW_NAME = 50;

const savedViewSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(MAX_VIEW_NAME),
  filters: z.object({
    q: z.string().max(100),
    assignees: z.array(z.string().min(1).max(200)).max(1),
    due: z.enum(['any', 'overdue', 'today', 'upcoming', 'none']),
    priority: z.enum(['any', ...CARD_PRIORITIES]),
    column: z.string().max(200),
  }),
});

export type SavedBoardView = { id: string; name: string; filters: Filters };

export function savedBoardViewsKey(actorId: string, boardIds: readonly string[]): string {
  return `flowboard.saved-board-views.v1:${JSON.stringify([actorId, [...new Set(boardIds)].sort()])}`;
}

export function readSavedBoardViews(storage: Pick<Storage, 'getItem'>, key: string): SavedBoardView[] {
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > 32_000) return [];
    return savedViewSchema.array().max(MAX_SAVED_BOARD_VIEWS).safeParse(JSON.parse(raw)).data ?? [];
  } catch {
    return [];
  }
}

export function writeSavedBoardViews(storage: Pick<Storage, 'setItem' | 'removeItem'>, key: string, views: SavedBoardView[]): void {
  const valid = savedViewSchema.array().max(MAX_SAVED_BOARD_VIEWS).parse(views);
  if (valid.length === 0) storage.removeItem(key);
  else storage.setItem(key, JSON.stringify(valid));
}
