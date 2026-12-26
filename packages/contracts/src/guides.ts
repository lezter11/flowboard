import { z } from 'zod';
import { createDataEnvelopeSchema } from './common.ts';

export const GUIDE_IDS = ['welcome', 'plan-and-link', 'card-workflow', 'board-management', 'collaboration'] as const;
export const guideIdSchema = z.enum(GUIDE_IDS);
export type GuideId = z.infer<typeof guideIdSchema>;

export const guideInputSchema = z.strictObject({
  outcome: z.enum(['completed', 'skipped', 'dismissed']),
});
export type GuideInput = z.infer<typeof guideInputSchema>;

export const guidesResponseSchema = createDataEnvelopeSchema(z.object({
  available: z.boolean(),
  eligible: guideIdSchema,
  seen: z.array(guideIdSchema).max(GUIDE_IDS.length),
}));
export type GuidesResponse = z.infer<typeof guidesResponseSchema>['data'];
export const guideReceiptResponseSchema = createDataEnvelopeSchema(z.object({ available: z.boolean() }));
