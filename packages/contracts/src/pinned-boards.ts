import { z } from 'zod';
import { createDataEnvelopeSchema, utcIsoTimestampSchema } from './common.ts';

export const MAX_PINNED_BOARDS = 5;

export const pinnedBoardSchema = z.object({
  boardId: z.string().min(1),
  projectId: z.string().min(1),
  boardName: z.string().min(1).max(100),
  projectName: z.string().min(1).max(100),
  pinnedAt: utcIsoTimestampSchema,
});
export type PinnedBoard = z.infer<typeof pinnedBoardSchema>;

export const pinnedBoardsDataSchema = z.object({
  available: z.boolean(),
  boards: z.array(pinnedBoardSchema).max(MAX_PINNED_BOARDS),
});
export type PinnedBoardsData = z.infer<typeof pinnedBoardsDataSchema>;

export const pinnedBoardsResponseSchema = createDataEnvelopeSchema(pinnedBoardsDataSchema);
export type PinnedBoardsResponse = z.infer<typeof pinnedBoardsResponseSchema>;

export const pinBoardResponseSchema = createDataEnvelopeSchema(pinnedBoardSchema);
export type PinBoardResponse = z.infer<typeof pinBoardResponseSchema>;
