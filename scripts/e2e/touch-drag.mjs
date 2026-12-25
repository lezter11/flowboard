import assert from 'node:assert/strict';

/** Real touch input through the DevTools protocol, so Chrome decides itself what is a tap, a scroll or a long press. */
export async function touchPad(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ id, radiusX: 8, radiusY: 8, force: 1, ...point })) });
  return {
    down: (...points) => send('touchStart', points),
    move: (...points) => send('touchMove', points),
    up: () => send('touchEnd', []),
    lost: () => send('touchCancel', []),
    async glide(from, to, steps = 12, wait = 16) {
      for (let i = 1; i <= steps; i++) {
        await send('touchMove', [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]);
        await page.waitForTimeout(wait);
      }
    },
  };
}

/**
 * Press-and-hold dragging in an emulated phone. `open(url)` returns a page with touch, `titles` are three cards at the top of the
 * first column, `orderIn(column)` reads the saved order from the database.
 */
export async function touchDragFlow({ page, expect, columns, titles, orderIn }) {
  const pad = await touchPad(page);
  const lane = (column) => page.locator(`[data-column-id="${column.id}"]`);
  const card = (title) => page.locator('#board .card[data-card-id]').filter({ has: page.getByRole('button', { name: title, exact: true }) });
  const centre = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2 - 30, y: box.y + box.height / 2 }; };
  const carried = page.locator('.touch-ghost');
  let moves = 0;
  const count = (request) => { if (request.method() === 'POST' && /\/cards\/[^/]+\/move$/.test(new URL(request.url()).pathname)) moves++; };
  page.on('request', count);
  const [first, second, third] = titles;
  const before = await orderIn(columns[0]);

  // A swipe scrolls the column and never picks a card up.
  const body = lane(columns[0]).locator('.column-body');
  const start = await centre(card(second));
  await pad.down(start);
  await pad.glide(start, { x: start.x, y: start.y - 160 });
  assert.equal(await carried.count(), 0);
  await pad.up();
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(40);
  await body.evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A tap opens the card.
  const tap = await centre(card(first).locator('.card-title'));
  await pad.down(tap);
  await pad.up();
  await expect(page.getByRole('dialog', { name: `Card details: ${first}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close card details', exact: true }).click();
  await expect(page.locator('#cardDrawer')).toHaveCount(0); // it slides out over the board first

  // Holding without moving, a second finger and a lost touch all put the card back and open nothing.
  const hold = async () => { const at = await centre(card(first)); await pad.down(at); await expect(carried).toHaveCount(1); return at; };
  await hold();
  await pad.up();
  await expect(carried).toHaveCount(0);
  const held = await hold();
  await pad.glide(held, { x: held.x, y: held.y + 90 }, 6);
  await pad.down({ x: held.x, y: held.y + 90 }, { x: held.x + 60, y: held.y + 200 });
  await expect(carried).toHaveCount(0);
  await pad.up();
  const again = await hold();
  await pad.glide(again, { x: again.x, y: again.y + 90 }, 6);
  await pad.lost();
  await expect(carried).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  assert.equal(moves, 0, 'nothing was saved');
  assert.deepEqual(await orderIn(columns[0]), before);

  // Within a column: the first card goes below the second, and the page does not scroll under the finger.
  let saved = page.waitForResponse((response) => /\/cards\/[^/]+\/move$/.test(new URL(response.url()).pathname));
  const from = await hold();
  const below = await card(second).boundingBox();
  await pad.glide(from, { x: from.x, y: below.y + below.height - 8 });
  await expect(page.locator('.drop-line')).toHaveCount(1);
  assert.equal(await body.evaluate((element) => element.scrollTop), 0);
  await pad.up();
  assert.equal((await saved).status(), 200);
  await expect.poll(async () => (await orderIn(columns[0])).slice(0, 3)).toEqual([second, first, third]);
  await expect(page.locator('.card-move[aria-disabled="true"]')).toHaveCount(0);

  // To the next column: resting at the right edge brings it into view.
  const board = page.locator('#board');
  saved = page.waitForResponse((response) => /\/cards\/[^/]+\/move$/.test(new URL(response.url()).pathname));
  const origin = await hold();
  const edge = { x: page.viewportSize().width - 6, y: origin.y };
  await pad.glide(origin, edge);
  await expect.poll(async () => { const box = await lane(columns[1]).boundingBox(); return box.x < 60; }, { timeout: 8000 }).toBe(true);
  assert.ok(await board.evaluate((element) => element.scrollLeft) > 100);
  await pad.glide(edge, { x: 170, y: origin.y }, 6);
  await pad.up();
  assert.equal((await saved).status(), 200);
  await expect.poll(async () => (await orderIn(columns[1])).includes(first)).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  assert.equal(moves, 2);

  // The Move button is still there for people who do not drag.
  await expect(card(first).getByRole('button', { name: `Move card: ${first}`, exact: true })).toBeVisible();
  page.off('request', count);
}
