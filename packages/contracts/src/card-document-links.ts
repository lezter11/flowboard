import { z } from 'zod';

export const MAX_CARD_DOCUMENT_LINKS = 10;
const MAX_LINK_URL_LENGTH = 2000;
// The field keeps its original name (documentLinks). It now holds any web link, not only Google files.
const LINK_HELP = 'Use a full web address that starts with https://, with a plain site name and no port or sign-in details.';

/**
 * A link people can click, never one Flowboard opens by itself. Reject the spellings that hide where
 * a link goes: other schemes, sign-in details, ports, bare IP addresses and private names. Site names must be
 * plain ASCII, so an international name appears in its raw xn-- form instead of looking like another site.
 */
export function isSafeLinkUrl(value: string): boolean {
  if (/[\s\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) || !/^https:\/\/[^/]/i.test(value)) return false;
  const spelledHost = value.slice('https://'.length).split(/[/?#]/, 1)[0]!;
  // Letters, digits, dots and hyphens only: this also rules out user@host, host:port and [IPv6].
  if (!/^[a-z0-9.-]+$/i.test(spelledHost)) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname;
  if (host !== spelledHost.toLowerCase() || url.port || url.username || url.password) return false;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])$/.test(host)) return false;
  if (/\.(?:local|localhost|internal|intranet|lan|home|corp|test|invalid|example)$/.test(host)) return false;
  // The platform parser removes dot segments, so the visible path would differ from the opened one.
  const path = value.slice('https://'.length + spelledHost.length).split(/[?#]/, 1)[0]!;
  return !/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path);
}

export const cardDocumentLinkSchema = z.object({
  title: z.string().trim().min(1, 'Enter a name for the link.').max(100, 'Link names can contain up to 100 characters.')
    .refine(title => !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(title), 'Link names must use printable text.'),
  url: z.string().trim().max(MAX_LINK_URL_LENGTH, 'This link is too long.').refine(isSafeLinkUrl, LINK_HELP),
}).strict();

export type CardDocumentLink = z.infer<typeof cardDocumentLinkSchema>;

export const cardDocumentLinksSchema = z.array(cardDocumentLinkSchema)
  .max(MAX_CARD_DOCUMENT_LINKS, 'A card can have up to 10 links.')
  .refine(links => {
    // Ignore the case of the fixed HTTPS origin. The path and query are case-sensitive.
    const comparable = links.map(link => link.url.replace(
      /^https:\/\/[^/?#]+/i, origin => origin.toLowerCase(),
    ));
    return new Set(comparable).size === links.length;
  }, 'This link is already on the card.');
