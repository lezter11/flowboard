/**
 * Counts "- [ ] item" lines of a description inside PostgreSQL, so a board read never sends whole descriptions to the API.
 * The rules are the ones in apps/web/src/lib/checklist.ts; card-checklist.test.ts runs both over the same texts.
 * Lines between ``` fences are code, not items. Each line is tested on its own: one pattern over a whole 20,000 character
 * description took PostgreSQL about eight times longer.
 * `description` is a trusted column expression, never user input.
 */
const FENCE = '^[ \\t]*```[^`]*$';
const ITEM = '^[ \\t]*[-*+][ \\t]+\\[[ xX]\\][ \\t]+[^ \\t\\r]';

export const checklistCountsLateral = (description: string): string => `CROSS JOIN LATERAL (
  SELECT COUNT(*)::int AS checklist_total, (COUNT(*) FILTER (WHERE substr(l.line, strpos(l.line, '[') + 1, 1) <> ' '))::int AS checklist_done
  FROM (
    SELECT line, SUM(CASE WHEN strpos(line, '\`\`\`') > 0 AND line ~ '${FENCE}' THEN 1 ELSE 0 END) OVER (ORDER BY n) % 2 = 0 AS plain
    FROM string_to_table(CASE WHEN strpos(${description}, '[') > 0 THEN ${description} END, E'\\n') WITH ORDINALITY AS part(line, n)
  ) l
  WHERE l.plain AND strpos(l.line, '[') > 0 AND l.line ~ '${ITEM}'
) checklist`;

const EXCERPT_NOISE = '(^|\\n)[ \\t]*[-*+][ \\t]+\\[[ xX]\\][ \\t]|<[^>]*>|[#*_`~>\\[\\]]';

/** Plain-text start of a description. Checklist marks are dropped whole, so a card does not read "- x Buy milk". */
export const descriptionExcerpt = (description: string): string =>
  `LEFT(BTRIM(REGEXP_REPLACE(REGEXP_REPLACE(LEFT(COALESCE(${description}, ''), 4000), '${EXCERPT_NOISE}', ' ', 'g'), '\\s+', ' ', 'g')), 160)`;

export const checklistField = (row: { checklist_total: number; checklist_done: number }) =>
  row.checklist_total > 0 ? { checklist: { done: row.checklist_done, total: row.checklist_total } } : {};
