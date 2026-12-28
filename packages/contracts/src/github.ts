import { z } from 'zod';
import { createDataEnvelopeSchema, utcIsoTimestampSchema } from './common.ts';

/** GitHub pull requests on cards. One signed webhook per project; Flowboard never calls GitHub. */
export const MAX_GITHUB_REPOSITORIES = 20;
export const MAX_CARD_PULL_REQUESTS = 50;

/** owner/name as GitHub writes it. Compared without case, so it is stored in lowercase. */
export const githubRepositorySchema = z.string().trim().max(201, 'This repository name is too long.')
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,98}[A-Za-z0-9_])?\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/, 'Write each repository as owner/name, for example acme/website.');

export const connectGithubInputSchema = z.object({
  repositories: z.array(githubRepositorySchema.transform((name) => name.toLowerCase()))
    .max(MAX_GITHUB_REPOSITORIES, `List up to ${MAX_GITHUB_REPOSITORIES} repositories.`)
    .refine((names) => new Set(names).size === names.length, 'Each repository can be listed once.')
    .default([]),
}).strict();
export type ConnectGithubInput = z.input<typeof connectGithubInputSchema>;

export const rotateGithubSecretInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
}).strict();
export type RotateGithubSecretInput = z.infer<typeof rotateGithubSecretInputSchema>;

export const GITHUB_DELIVERY_RESULTS = [
  'ping', 'updated', 'no_card', 'repository_not_listed', 'public_fork', 'project_archived',
] as const;
export const githubDeliveryResultSchema = z.enum(GITHUB_DELIVERY_RESULTS);
export type GithubDeliveryResult = z.infer<typeof githubDeliveryResultSchema>;

/** Never carries the secret, its salt or its key fingerprint. */
export const githubConnectionSchema = z.object({
  id: z.string().min(1),
  webhookUrl: z.string().url(),
  repositories: z.array(z.string()).max(MAX_GITHUB_REPOSITORIES),
  /** The server key behind the secret changed, so GitHub's copy no longer works. */
  needsNewSecret: z.boolean(),
  /** Who last saw the secret, and whether they can still manage this project. */
  secretSetBy: z.object({ displayName: z.string(), managesProject: z.boolean() }).strict(),
  secretSetAt: utcIsoTimestampSchema,
  lastDelivery: z.object({ at: utcIsoTimestampSchema, result: githubDeliveryResultSchema }).strict().nullable(),
  version: z.number().int().positive(),
  createdAt: utcIsoTimestampSchema,
}).strict();
export type GithubConnection = z.infer<typeof githubConnectionSchema>;

/** available is false until the server is ready for this feature. It is a calm state, not an error. */
export const githubIntegrationSchema = z.object({
  available: z.boolean(),
  exampleCardKey: z.string().optional(),
  connection: githubConnectionSchema.nullable(),
}).strict();
export type GithubIntegration = z.infer<typeof githubIntegrationSchema>;
export const githubIntegrationResponseSchema = createDataEnvelopeSchema(githubIntegrationSchema);

/** The only two responses that carry the secret: create and rotate. */
export const githubSecretResponseSchema = createDataEnvelopeSchema(z.object({
  connection: githubConnectionSchema,
  secret: z.string().min(1),
}).strict());
export type GithubSecretResponse = z.infer<typeof githubSecretResponseSchema>;

export const PULL_REQUEST_STATES = ['open', 'draft', 'merged', 'closed'] as const;
export const pullRequestStateSchema = z.enum(PULL_REQUEST_STATES);
export type PullRequestState = z.infer<typeof pullRequestStateSchema>;

export const cardPullRequestSchema = z.object({
  id: z.string().min(1),
  repository: z.string().min(1),
  number: z.number().int().positive(),
  url: z.string().startsWith('https://github.com/'),
  title: z.string().min(1).max(300),
  state: pullRequestStateSchema,
  authorLogin: z.string().nullable(),
  updatedAt: utcIsoTimestampSchema,
}).strict();
export type CardPullRequest = z.infer<typeof cardPullRequestSchema>;
export const cardPullRequestsResponseSchema = createDataEnvelopeSchema(z.array(cardPullRequestSchema).max(MAX_CARD_PULL_REQUESTS)).extend({ undoMove: z.object({ columnId:z.string().optional(), number:z.number().int().positive(), version:z.number().int(), boardVersion:z.number().int() }).optional(), connected: z.boolean().optional() });

export const githubWebhookResponseSchema = createDataEnvelopeSchema(z.object({
  result: z.enum(['pong', 'processed', 'duplicate', 'ignored']),
}).strict());
export type GithubWebhookResult = z.infer<typeof githubWebhookResponseSchema>['data']['result'];

export const prMovesInputSchema = z.object({
  opened: z.string().min(1).max(200).nullable(),
  merged: z.string().min(1).max(200).nullable(),
  revision: z.string().uuid().nullable(),
}).strict();
export const prMovesResponseSchema = z.object({
  data: prMovesInputSchema.extend({ columns: z.array(z.object({ id:z.string(), name:z.string() })) }).nullable(),
});
export type PrMovesResponse = z.infer<typeof prMovesResponseSchema>;
export type PrList = z.infer<typeof cardPullRequestsResponseSchema>;
