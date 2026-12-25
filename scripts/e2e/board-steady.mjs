import assert from 'node:assert/strict';

/** The board keeps its place while a filter loads or a move saves, and Clear filters is offered where nothing matches. */
export async function boardSteadyFlow({ page, expect, fixture }) {
  const boardPath = `/api/v1/boards/${fixture.board.id}`;
  const top = async (selector) => (await page.locator(selector).first().boundingBox()).y;
  const card = '[data-card-id]';
  const firstMove = page.locator('.card-move').first();
  const search = page.getByRole('searchbox', { name: 'Search cards' });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const isSearch = (url) => url.pathname === boardPath && url.searchParams.has('titleQuery');
  await page.route(isSearch, async (route) => { await held; await route.continue(); });

  const before = { board: await top('#board'), card: await top(card) };
  await search.fill('Regression card 0');
  await expect(firstMove).toHaveAttribute('aria-disabled', 'true');
  await expect(firstMove).toHaveAccessibleName(/^Move card: /);
  await firstMove.click({ force: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  assert.deepEqual({ board: await top('#board'), card: await top(card) }, before, 'nothing moves while a search loads');
  release();
  await expect(page.locator('.board-status')).toContainText('9 of');
  await expect(firstMove).not.toHaveAttribute('aria-disabled', 'true');
  assert.equal(await top('#board'), before.board, 'nothing moves once the result is in');
  await page.unroute(isSearch);

  // A column with cards but no match offers its own button; it clears the search too.
  await search.fill('no card has this title');
  const all = page.locator('.board-no-match > div');
  await expect(all).toBeVisible();
  assert.equal(await top('#board'), before.board, 'the message lies over the board');
  await all.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(page.locator(card).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
}
