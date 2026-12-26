import crypto from 'node:crypto';
import type { PullRequestState } from '@flowboard/contracts';

// Pure rules for the GitHub webhook: secret, signature, payload and card keys. No database, no network.

export const GITHUB_WEBHOOK_PATH = '/api/v1/webhooks/github';
export const isGithubWebhookPath = (path: string): boolean => path.startsWith(`${GITHUB_WEBHOOK_PATH}/`);

// --- Secret ---------------------------------------------------------------------------------
//
// GitHub signs with the original secret, so a one-way hash of it cannot verify a delivery. The secret
// is therefore derived when needed: HMAC(key made from the Worker's CURSOR_SECRET, connection id + salt).
// The database keeps only the random salt, which is useless without the Worker secret, and there is no
// ciphertext to protect. Cost: changing CURSOR_SECRET changes every webhook secret. The stored key
// fingerprint makes that visible (needsNewSecret), and "Make a new secret" repairs it.

const hmac = (key: string | Buffer, value: string | Uint8Array) => crypto.createHmac('sha256', key).update(value);

export interface WebhookKey { key: Buffer; id: string }

/** null when the Worker has no usable CURSOR_SECRET (same 32-byte minimum as the board-access cursors). */
export function webhookKey(cursorSecret: string | undefined): WebhookKey | null {
  if (!cursorSecret || Buffer.byteLength(cursorSecret, 'utf8') < 32) return null;
  // A labelled subkey: a webhook secret can never double as a cursor signature, or the reverse.
  const key = hmac(cursorSecret, 'flowboard/github-webhook-secret/v1').digest();
  return { key, id: hmac(key, 'fingerprint').digest('hex').slice(0, 16) };
}

export const newSalt = (): string => crypto.randomBytes(32).toString('hex');

export function deriveSecret(key: WebhookKey, connectionId: string, salt: string): string {
  return `fbgh_${hmac(key.key, `${connectionId}:${salt}`).digest('hex')}`;
}

// --- Signature ------------------------------------------------------------------------------

/** X-Hub-Signature-256 over the exact bytes received, compared in constant time. */
export function verifySignature(secret: string, body: Uint8Array, header: string | undefined): boolean {
  const match = /^sha256=([0-9a-f]{64})$/.exec(header ?? '');
  const expected = hmac(secret, body).digest();
  const given = match ? Buffer.from(match[1]!, 'hex') : Buffer.alloc(expected.length);
  return crypto.timingSafeEqual(expected, given) && match !== null;
}

export const bodyDigest = (body: Uint8Array): string => crypto.createHash('sha256').update(body).digest('hex');

// --- Payload --------------------------------------------------------------------------------

/** Other pull_request actions (synchronize, labeled, assigned...) change nothing Flowboard shows. */
const HANDLED_ACTIONS = new Set(['opened', 'edited', 'reopened', 'closed', 'ready_for_review', 'converted_to_draft']);

export interface PullRequestEvent {
  action: string;
  repositoryId: string;
  repository: string;
  /** Anyone on GitHub can open one of these, so it must not write to a private board. */
  fromPublicFork: boolean;
  number: number;
  url: string;
  title: string;
  state: PullRequestState;
  authorLogin: string | null;
  updatedAt: Date;
  /** Branch, title and the start of the description, in the order keys are taken from them. */
  keySources: string[];
}

const MAX_BODY_SCAN = 20_000;
const REPOSITORY = /^[A-Za-z0-9_-]{1,100}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
type Json = Record<string, unknown>;
const object = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const positive = (value: unknown, max: number): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max ? value : null;

/** One plain line: no control, zero-width, direction-changing or unpaired surrogate characters. */
export function cleanLine(value: string, max: number): string {
  const line = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/[\p{Cf}\p{Cs}]/gu, '').replace(/\s+/g, ' ').trim();
  // Count characters the way PostgreSQL does, so an emoji is never cut in half.
  return [...line].slice(0, max).join('').trim();
}

/** The start of a text, without a word cut in half at the end: WEB-1234 must not be read as WEB-123. */
export function startOf(value: string, max: number): string {
  if (value.length <= max) return value;
  const inWord = (at: number) => /[A-Za-z0-9-]/.test(value[at]!);
  let end = max;
  if (inWord(max)) while (end > 0 && inWord(end - 1)) end--;
  return value.slice(0, end);
}

/** 'ignored' is a valid event Flowboard has no use for; null is a shape GitHub does not send. */
export function readPullRequestEvent(payload: unknown): PullRequestEvent | 'ignored' | null {
  const root = object(payload);
  if (!root || typeof root.action !== 'string') return null;
  if (!HANDLED_ACTIONS.has(root.action)) return 'ignored';
  const pr = object(root.pull_request);
  const repo = object(root.repository);
  if (!pr || !repo) return null;
  const number = positive(pr.number, 2_147_483_647);
  const repositoryId = positive(repo.id, Number.MAX_SAFE_INTEGER);
  const repository = text(repo.full_name);
  const updatedAt = new Date(text(pr.updated_at));
  if (!number || !repositoryId || !REPOSITORY.test(repository) || Number.isNaN(updatedAt.getTime())) return null;
  if (pr.state !== 'open' && pr.state !== 'closed') return null;
  // Only github.com. The link is built here, so a payload can never choose where people are sent.
  const url = `https://github.com/${repository}/pull/${number}`;
  if (text(pr.html_url).toLowerCase() !== url.toLowerCase()) return null;
  const head = object(pr.head);
  const headRepositoryId = object(head?.repo)?.id;
  const login = cleanLine(text(object(pr.user)?.login), 100);
  return {
    action: root.action,
    repositoryId: String(repositoryId),
    repository,
    fromPublicFork: repo.private !== true && headRepositoryId !== repositoryId,
    number,
    url,
    title: cleanLine(text(pr.title), 300) || `Pull request #${number}`,
    state: pr.state === 'closed' ? (pr.merged === true ? 'merged' : 'closed') : pr.draft === true ? 'draft' : 'open',
    authorLogin: login || null,
    updatedAt,
    keySources: [startOf(text(head?.ref), 1_000), startOf(text(pr.title), 1_000), startOf(text(pr.body), MAX_BODY_SCAN)],
  };
}

// --- Card keys ------------------------------------------------------------------------------

export const MAX_CARDS_PER_PULL_REQUEST = 10;

/** Card numbers written with this project's prefix (WEB-101, web-101), first mention first. */
export function cardNumbersIn(sources: readonly string[], keyPrefix: string, max = MAX_CARDS_PER_PULL_REQUEST): string[] {
  const found = new Set<string>();
  const wanted = keyPrefix.toUpperCase();
  for (const source of sources) {
    // Bounded repeats and no nesting: linear time on any input.
    for (const match of source.matchAll(/(?<![A-Za-z0-9])([A-Za-z0-9]{1,16})-([1-9][0-9]{0,14})(?![A-Za-z0-9])/g)) {
      if (match[1]!.toUpperCase() !== wanted) continue;
      found.add(match[2]!);
      if (found.size >= max) return [...found];
    }
  }
  return [...found];
}
