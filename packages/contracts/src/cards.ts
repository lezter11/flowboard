import { pullRequestStateSchema } from './github.ts';
import { z } from 'zod';
import { cardDocumentLinksSchema } from './card-document-links.ts';
import {
  createDataEnvelopeSchema,
  createPaginatedEnvelopeSchema,
  dateOnlySchema,
  nullableDateOnlySchema,
  personDisplaySchema,
  utcIsoTimestampSchema,
} from './common.ts';

export const CARD_PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export const prioritySchema = z.enum(CARD_PRIORITIES);
export type Priority = z.infer<typeof prioritySchema>;

export const CARD_STATES = ['active', 'trashed', 'purged'] as const;
export const cardStateSchema = z.enum(CARD_STATES);
export type CardState = z.infer<typeof cardStateSchema>;

export const createCardInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Card title cannot be empty')
    .max(200, 'Card title cannot exceed 200 characters'),
  columnId: z.string().min(1, 'Column ID is required'),
  description: z.string().max(20000, 'Description cannot exceed 20,000 characters').optional().default(''),
  priority: prioritySchema.optional().default('none'),
  dueDate: nullableDateOnlySchema.optional().default(null),
  assigneeIds: z
    .array(z.string().min(1))
    .max(20, 'At most 20 assignees can be assigned')
    .refine((items) => new Set(items).size === items.length, {
      message: 'Assignee IDs must be unique',
    })
    .optional()
    .default([]),
  placement: z.literal('first').optional(),
  expectedBoardVersion: z.number().int().nonnegative(),
}).strict();
export type CreateCardInput = z.infer<typeof createCardInputSchema>;

// A machine may change only one person per operation, never replace an entire selection.
export const machineAssignmentInputSchema = z.object({
  userId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  assigned: z.boolean(),
  expectedVersion: z.number().int().nonnegative(),
}).strict();

const repeatSchema = z.enum(['daily', 'weekly', 'monthly']).nullable().optional();

export const updateCardInputSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Card title cannot be empty')
      .max(200, 'Card title cannot exceed 200 characters')
      .optional(),
    description: z.string().max(20000, 'Description cannot exceed 20,000 characters').nullable().optional(),
    documentLinks: cardDocumentLinksSchema.optional(),
    duplicateOfCardId: z.string().trim().min(1).max(200).nullable().optional(),
    priority: prioritySchema.optional(),
    repeat: repeatSchema,
    repeatZone: z.string().min(1).max(100).optional(),
    dueDate: nullableDateOnlySchema.optional(),
    assigneeIds: z
      .array(z.string().min(1))
      .max(20, 'At most 20 assignees can be assigned')
      .refine((items) => new Set(items).size === items.length, {
        message: 'Assignee IDs must be unique',
      })
      .optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (data) =>
      data.title !== undefined ||
      data.description !== undefined ||
      data.documentLinks !== undefined ||
      data.priority !== undefined ||
      data.repeat !== undefined ||
      data.dueDate !== undefined ||
      data.assigneeIds !== undefined ||
      data.duplicateOfCardId !== undefined,
    { message: 'At least one field to update must be provided' },
  )
  .refine(
    (data) => data.duplicateOfCardId === undefined ||
      [data.repeat, data.repeatZone, data.title, data.description, data.documentLinks, data.priority, data.dueDate, data.assigneeIds]
        .every((field) => field === undefined),
    { message: 'Change duplicate resolution separately from card fields', path: ['duplicateOfCardId'] },
  );
export type UpdateCardInput = z.infer<typeof updateCardInputSchema>;

export const moveCardInputSchema = z.object({
  toColumnId: z.string().min(1, 'Destination column ID is required'),
  previousCardId: z.string().min(1).nullable(),
  nextCardId: z.string().min(1).nullable(),
  expectedVersion: z.number().int().nonnegative(),
  expectedBoardVersion: z.number().int().nonnegative(),
}).strict();
export type MoveCardInput = z.infer<typeof moveCardInputSchema>;

/** Undo is a versioned command, with the same strict boundary as move. */
export const moveUndoInputSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  expectedBoardVersion: z.number().int().nonnegative(),
}).strict();
export type MoveUndoInput = z.infer<typeof moveUndoInputSchema>;

export const approvalInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), approverId: z.string().min(1).max(200), expectedVersion: z.number().int().positive() }).strict(),
  z.object({ action: z.enum(['approved', 'changes']), expectedVersion: z.number().int().positive() }).strict(),
]);
export const approvalPeopleResponseSchema = z.object({ data: z.array(z.object({ id: z.string(), name: z.string(), nameSuffix: z.number().int().min(2).optional() })).max(500) });
const approvalSchema = z.object({
  approverId: z.string(), requesterId: z.string(), status: z.enum(['pending', 'approved', 'changes']),
});

export const cardSummarySchema = z.object({
  pullRequest: z.object({ state: pullRequestStateSchema, count: z.number().int().positive() }).optional(),
  id: z.string().min(1),
  boardId: z.string().min(1),
  columnId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  // Added optionally (additive): human key such as WEB-101, and up to 160 plain-text characters.
  key: z.string().min(1).optional(),
  descriptionExcerpt: z.string().max(160).optional(),
  priority: prioritySchema,
  dueDate: nullableDateOnlySchema,
  assigneeIds: z.array(z.string().min(1)),
  position: z.number().int().nonnegative(),
  approval: approvalSchema.nullable().optional(),
  version: z.number().int().nonnegative(),
  commentCount: z.number().int().nonnegative(),
  imageCount: z.number().int().nonnegative(),
  // Optional, additive: checklist lines ("- [ ] item") in the description. Absent when there are none, or on an older API.
  checklist: z.object({ done: z.number().int().nonnegative(), total: z.number().int().positive() }).optional(),
  createdAt: utcIsoTimestampSchema,
  updatedAt: utcIsoTimestampSchema,
});
export type CardSummary = z.infer<typeof cardSummarySchema>;

export const cardSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1).optional(),
  // Null for cards created before creator tracking, or when no creation fact exists.
  createdBy: personDisplaySchema.nullable().optional(),
  workspaceId: z.string().min(1),
  projectId: z.string().min(1),
  boardId: z.string().min(1),
  columnId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  repeat: repeatSchema,
  description: z.string().max(20000),
  documentLinks: cardDocumentLinksSchema.optional(),
  duplicateOfCardId: z.string().min(1).optional(),
  duplicateOriginal: z.object({ id: z.string().min(1), title: z.string().min(1) }).strict().optional(),
  priority: prioritySchema,
  dueDate: nullableDateOnlySchema,
  assigneeIds: z.array(z.string().min(1)),
  position: z.number().int().nonnegative(),
  approval: approvalSchema.nullable().optional(),
  version: z.number().int().nonnegative(),
  state: cardStateSchema,
  deletedAt: utcIsoTimestampSchema.nullable(),
  deletedBy: z.string().min(1).nullable(),
  restoreUntil: utcIsoTimestampSchema.nullable(),
  commentCount: z.number().int().nonnegative(),
  imageCount: z.number().int().nonnegative(),
  createdAt: utcIsoTimestampSchema,
  updatedAt: utcIsoTimestampSchema,
});
export type Card = z.infer<typeof cardSchema>;

export const cardResponseSchema = createDataEnvelopeSchema(cardSchema);
export type CardResponse = z.infer<typeof cardResponseSchema>;

export const cardListResponseSchema = createPaginatedEnvelopeSchema(cardSummarySchema);
export type CardListResponse = z.infer<typeof cardListResponseSchema>;

export const cardDueFilterSchema = z.enum(['overdue', 'today', 'upcoming', 'none']);
export type CardDueFilter = z.infer<typeof cardDueFilterSchema>;

export const cardsQuerySchema = z.object({
  columnId: z.string().min(1).optional(),
  query: z.string().trim().min(1).max(100).optional(),
  priority: prioritySchema.optional(),
  assigneeId: z.string().min(1).optional(),
  due: cardDueFilterSchema.optional(),
  cursor: z.string().min(1).max(4096).optional(),
  limit: z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(z.number().int().min(1).max(100)).optional(),
}).strict();
export type CardsQuery = z.infer<typeof cardsQuerySchema>;

export const boardCardsQuerySchema = cardsQuerySchema.extend({
  duplicates: z.literal('only').optional(),
  // Calendar range on the due date: both ends are included and either may be left out. Cards without a due date never match.
  dueFrom: dateOnlySchema.optional(),
  dueTo: dateOnlySchema.optional(),
});
export type BoardCardsQuery = z.infer<typeof boardCardsQuerySchema>;

/** Legacy requests and workspace routes require an explicit project. */
export const myTasksQuerySchema = z.object({
  projectId: z.string().trim().min(1),
  workspaceId: z.string().min(1).optional(),
  due: cardDueFilterSchema.optional(),
  priority: prioritySchema.optional(),
  cursor: z.string().min(1).max(4096).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export const myWorkQuerySchema = myTasksQuerySchema.omit({ workspaceId: true }).extend({
  scope: z.literal('work'),
  projectId: z.string().trim().min(1).optional(),
  timezone: z.string().trim().min(1).max(100).refine(zone => {
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; }
    catch { return false; }
  }),
});
export type MyTasksQuery = z.infer<typeof myTasksQuerySchema>;
export const myTaskSummarySchema = cardSummarySchema.extend({
  projectName: z.string().optional(),
  boardName: z.string().optional(),
  columnTitle: z.string().optional(),
});
export const myTasksResponseSchema = createPaginatedEnvelopeSchema(myTaskSummarySchema).extend({
  asOfDate: dateOnlySchema,
  timezone: z.string().min(1).max(100),
});
