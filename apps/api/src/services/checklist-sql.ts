/**
 * Counts "- [ ] item" lines of a description inside PostgreSQL, so a board read never sends whole descriptions to the API.
 * The rules are the ones in apps/web/src/lib/checklist.ts; card-checklist.test.ts runs both over the same texts.
 * Lines between ``` fences are code, not items. Both patterns are anchored to a line and never backtrack across lines.
 * `description` is a trusted column expression, never user input.
 */
const FENCE = '^[ \\t]*```[^`\\n]*$';
const ITEM = '^[ \\t]*[-*+][ \\t]+\\[([ xX])\\][ \\t]+[^ \\t\\r\\n]';

export const checklistCountsLateral = (description: string): string => `CROSS JOIN LATERAL (
  SELECT COUNT(*)::int AS checklist_total, (COUNT(*) FILTER (WHERE mark.found[1] <> ' '))::int AS checklist_done
  FROM regexp_split_to_table(CASE WHEN strpos(${description}, '[') > 0 THEN ${description} END, '${FENCE}', 'w') WITH ORDINALITY AS part(body, n)
  CROSS JOIN LATERAL regexp_matches(part.body, '${ITEM}', 'gw') AS mark(found)
  WHERE part.n % 2 = 1
) checklist`;

const EXCERPT_NOISE = '(^|\\n)[ \\t]*[-*+][ \\t]+\\[[ xX]\\][ \\t]|<[^>]*>|[#*_`~>\\[\\]]';

/** Plain-text start of a description. Checklist marks are dropped whole, so a card does not read "- x Buy milk". */
export const descriptionExcerpt = (description: string): string =>
  `LEFT(BTRIM(REGEXP_REPLACE(REGEXP_REPLACE(COALESCE(${description}, ''), '${EXCERPT_NOISE}', ' ', 'g'), '\\s+', ' ', 'g')), 160)`;

export const checklistField = (row: { checklist_total: number; checklist_done: number }) =>
  row.checklist_total > 0 ? { checklist: { done: row.checklist_done, total: row.checklist_total } } : {};
