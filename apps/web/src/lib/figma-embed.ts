/**
 * Turns a Figma link into Figma's official embed address (Embed Kit 2.0, https://developers.figma.com/docs/embeds/embed-figma-file/).
 * The address is built from a known file type and a checked file key only. Nothing else from the pasted link reaches the frame,
 * apart from the ids that say which part of the file to show, and those must look like ids.
 */
export interface FigmaEmbed { src: string; what: string }

const TYPES: Record<string, { type: string; what: string }> = {
  design: { type: 'design', what: 'design' }, file: { type: 'design', what: 'design' }, // Older links say "file"; the embed calls it design.
  board: { type: 'board', what: 'board' }, proto: { type: 'proto', what: 'prototype' }, slides: { type: 'slides', what: 'slides' }, deck: { type: 'deck', what: 'slides' },
};
const KEY = /^[A-Za-z0-9]{10,64}$/;
const NODE = /^\d{1,12}[-:]\d{1,12}$/;

export function figmaEmbed(address: string): FigmaEmbed | null {
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !['figma.com', 'www.figma.com'].includes(url.hostname)) return null;
  let parts: string[];
  try { parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return null; }
  const [kind, key, ...rest] = parts;
  const known = Object.hasOwn(TYPES, kind ?? '') ? TYPES[kind!]! : null;
  // A branch has its own key further on. The main file would be the wrong thing to show, so there is no preview for it.
  // Figma writes both /design/KEY/branch/... and /design/KEY/file-name/branch/...
  if (!known || !KEY.test(key ?? '') || rest.slice(0, 2).includes('branch')) return null;
  const query = new URLSearchParams({ 'embed-host': 'flowboard' });
  for (const name of ['node-id', 'starting-point-node-id']) {
    const value = url.searchParams.get(name);
    if (value && NODE.test(value)) query.set(name, value.replace(':', '-'));
  }
  return { src: `https://embed.figma.com/${known.type}/${key}?${query}`, what: known.what };
}
