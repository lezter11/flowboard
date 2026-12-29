// Keep in sync with the web clipboard helper. MCP ships independently.
const LETTERS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i' };
const slug = (text: string) => text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[ßæœøđðþłı]/g, (char) => LETTERS[char]!)
  .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export const MAX_BRANCH = 60;
/**
 * "FLO-42" and "Fix login" give flo-42-fix-login. Only a-z, 0-9 and single hyphens, never one at either end, so Git and every shell
 * take it without quotes. Long titles are cut between words when possible. A title without any of those letters gives the key alone.
 */
export function branchName(key: string, title: string): string {
  const start = slug(key).slice(0, MAX_BRANCH);
  const full = [start, slug(title)].filter(Boolean).join('-');
  if (full.length <= MAX_BRANCH) return full || 'card';
  const cut = full.slice(0, MAX_BRANCH + 1);
  const word = cut.lastIndexOf('-');
  return (word > start.length ? cut.slice(0, word) : full.slice(0, MAX_BRANCH)).replace(/-+$/, '');
}
