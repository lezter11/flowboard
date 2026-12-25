import { z } from 'zod';

type Category = 'todo' | 'active' | 'done';
export interface BoardTemplate {
  id: string;
  name: string;
  /** Who it suits, in a few words. */
  hint: string;
  columns: ReadonlyArray<{ name: string; category: Category; color: string }>;
}

const SLATE = '#64748b', VIOLET = '#8b5cf6', SKY = '#0ea5e9', AMBER = '#f59e0b', RED = '#ef4444', PINK = '#ec4899', GREEN = '#10b981', TEAL = '#14b8a6';
const column = (name: string, category: Category, color: string) => ({ name, category, color });

export const BOARD_TEMPLATE_IDS = ['standard', 'simple', 'software', 'design', 'content', 'client', 'event', 'hiring', 'teaching'] as const;
export const boardTemplateIdSchema = z.enum(BOARD_TEMPLATE_IDS);
export type BoardTemplateId = z.infer<typeof boardTemplateIdSchema>;

/** Starting columns only. People can rename, reorder, add or remove them afterwards. */
export const BOARD_TEMPLATES: ReadonlyArray<BoardTemplate & { id: BoardTemplateId }> = [
  { id: 'standard', name: 'Standard', hint: 'A good start for most teams', columns: [
    column('Not started', 'todo', SLATE), column('In progress', 'active', SKY), column('Testing', 'active', AMBER), column('Blocked', 'active', RED), column('Completed', 'done', GREEN)] },
  { id: 'simple', name: 'Simple', hint: 'Three columns, nothing extra', columns: [
    column('To do', 'todo', SLATE), column('Doing', 'active', SKY), column('Done', 'done', GREEN)] },
  { id: 'software', name: 'Software', hint: 'Features, bugs and code review', columns: [
    column('Backlog', 'todo', SLATE), column('Ready', 'todo', VIOLET), column('In progress', 'active', SKY), column('In review', 'active', AMBER), column('Testing', 'active', PINK), column('Done', 'done', GREEN)] },
  { id: 'design', name: 'Design', hint: 'From brief to approved artwork', columns: [
    column('Brief', 'todo', SLATE), column('In design', 'active', VIOLET), column('Needs review', 'active', AMBER), column('Changes requested', 'active', RED), column('Approved', 'done', GREEN), column('Delivered', 'done', TEAL)] },
  { id: 'content', name: 'Content and marketing', hint: 'Posts, campaigns and newsletters', columns: [
    column('Ideas', 'todo', SLATE), column('Planned', 'todo', VIOLET), column('Writing', 'active', SKY), column('Editing', 'active', AMBER), column('Scheduled', 'active', PINK), column('Published', 'done', GREEN)] },
  { id: 'client', name: 'Client work', hint: 'Agencies and freelancers', columns: [
    column('New requests', 'todo', SLATE), column('Quoted', 'todo', VIOLET), column('In progress', 'active', SKY), column('With client', 'active', AMBER), column('Delivered', 'done', GREEN)] },
  { id: 'event', name: 'Event', hint: 'Venues, suppliers and guests', columns: [
    column('To arrange', 'todo', SLATE), column('Contacted', 'active', SKY), column('Waiting for reply', 'active', AMBER), column('Confirmed', 'active', VIOLET), column('Done', 'done', GREEN)] },
  { id: 'hiring', name: 'Hiring', hint: 'Move people from applied to hired', columns: [
    column('Applied', 'todo', SLATE), column('First call', 'active', SKY), column('Interview', 'active', VIOLET), column('Offer', 'active', AMBER), column('Hired', 'done', GREEN), column('Not this time', 'done', PINK)] },
  { id: 'teaching', name: 'Teaching', hint: 'Lessons, coursework and marking', columns: [
    column('To plan', 'todo', SLATE), column('Preparing', 'active', SKY), column('Teaching', 'active', VIOLET), column('Marking', 'active', AMBER), column('Finished', 'done', GREEN)] },
];

export function boardTemplate(id: BoardTemplateId = 'standard'): BoardTemplate {
  return BOARD_TEMPLATES.find((template) => template.id === id) ?? BOARD_TEMPLATES[0]!;
}
