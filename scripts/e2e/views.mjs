import assert from 'node:assert/strict';
import path from 'node:path';
import { cardAction } from './card-controls.mjs';

const WEB = 'http://127.0.0.1:44932';
const month = (iso, by) => { const [y, m] = iso.split('-').map(Number); const n = y * 12 + m - 1 + by; return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`; };

/** Calendar, checklists, Figma preview and the copy helpers, on a project of their own. The browser runs in a zone far behind UTC, so a date that went through a time zone would show a day early. */
export async function viewsFlow({ browser, api, expect, output, observations }) {
  const fixture = await api.fixture();
  const { board, hiddenBoard, columns, cards, call, pool, people } = fixture;
  const today = (await call('owner', 'GET', `/api/v1/boards/${board.id}`)).data.asOfDate;
  const [previous, current, next] = [-1, 0, 1].map((by) => month(today, by));
  const done = columns.find((column) => column.category === 'done');
  const due = (index, date) => pool.query('UPDATE cards SET due_date=$2 WHERE id=$1', [cards[index].id, date]);
  for (const index of [0, 1, 2, 3, 23]) await due(index, `${current}-15`);
  await due(22, `${previous}-05`);
  await due(20, `${next}-10`);
  await pool.query('UPDATE cards SET column_id=$2 WHERE id=$1', [cards[3].id, done.id]);

  const blocked = [];
  const open = async (role, options = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Pacific/Pago_Pago', locale: 'en-GB', ...options });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
      blocked.push(url.href);
      return route.abort();
    });
    await context.addCookies([{ name: 'flowboard_session', value: people[role].session.id, domain: '127.0.0.1', path: '/', sameSite: 'Lax', httpOnly: true }]);
    return { context, page: await context.newPage() };
  };
  const { context, page } = await open('owner');
  await page.goto(`${WEB}/board?id=${board.id}`, { waitUntil: 'networkidle', timeout: 60_000 });

  // Calendar
  const cardReads = [];
  page.on('request', (request) => { const url = new URL(request.url()); if (url.pathname.endsWith(`/boards/${board.id}/cards`)) cardReads.push(url.searchParams); });
  await page.getByRole('group', { name: 'Layout', exact: true }).getByRole('button', { name: 'Calendar', exact: true }).click();
  await expect(page).toHaveURL(/view=calendar/);
  const calendar = page.locator('#calendar');
  const day = (iso) => calendar.locator(`td[data-date="${iso}"]`);
  await expect(calendar.getByRole('status').first()).toHaveText('5 cards due');
  await expect(day(today)).toHaveAttribute('aria-current', 'date');
  await expect(day(`${current}-15`).locator('.cal-card')).toHaveCount(2);
  assert.equal(await day(`${current}-14`).locator('.cal-card').count(), 0, 'the day does not shift with the time zone');
  assert.equal(await calendar.locator('th').first().innerText().then((text) => text.startsWith('Mon')), true);
  assert.ok(cardReads.length <= 4, `one range read and one undated read, saw ${cardReads.length}`);
  await page.screenshot({ path: path.join(output, 'calendar.png') });
  const more = day(`${current}-15`).getByRole('button', { name: /^3 more on / });
  await more.click();
  const dayDialog = page.getByRole('dialog', { name: /15/ });
  await expect(dayDialog.locator('.cal-card')).toHaveCount(5);
  await expect(dayDialog.locator('.cal-card').last()).toHaveAccessibleName(/^Regression card 04, .*done/);
  await dayDialog.getByRole('button', { name: /^Regression card 24/ }).click();
  const drawer = page.getByRole('dialog', { name: /^Card details/ });
  await expect(drawer.getByRole('textbox', { name: 'Card title', exact: true })).toHaveValue('Regression card 24');
  await expect(drawer.getByRole('button', { name: 'Due date', exact: true })).toHaveText(new Date(`${current}-15T12:00:00`).toLocaleDateString('en-GB', { dateStyle: 'medium' }));
  // Changing the date in the drawer moves the card on the calendar.
  await drawer.getByRole('button', { name: 'Due date', exact: true }).click();
  await drawer.getByLabel('Type a date', { exact: true }).fill(`${current}-16`);
  await drawer.getByRole('button', { name: 'Apply', exact: true }).click();
  await drawer.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(drawer.getByRole('button', { name: /^(Save changes|Saving…|Try again)$/ })).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Close card details', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(more.or(day(`${current}-15`).getByRole('button', { name: /^2 more on / }))).toBeFocused();
  await expect(day(`${current}-16`).getByRole('button', { name: /^Regression card 24/ })).toBeVisible();
  await calendar.getByText('No due date').click();
  await expect(calendar.locator('.cal-undated .cal-card')).toHaveCount(17);
  await calendar.getByRole('button', { name: 'Next month' }).click();
  await expect(page).toHaveURL(new RegExp(`month=${next}`));
  await expect(day(`${next}-10`).getByRole('button', { name: /^Regression card 21/ })).toBeVisible();
  await page.reload({ waitUntil: 'networkidle' });
  await expect(day(`${next}-10`).getByRole('button', { name: /^Regression card 21/ })).toBeVisible();
  await calendar.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page).not.toHaveURL(/month=/);
  await calendar.getByRole('button', { name: 'Previous month' }).click();
  await expect(day(`${previous}-05`).getByRole('button', { name: /^Regression card 23, overdue/ })).toBeVisible();
  await calendar.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search cards' }).fill('card 24');
  await expect(calendar.getByRole('status').first()).toHaveText('1 card due');
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(calendar.getByRole('status').first()).toHaveText('5 cards due');
  observations.results.push({ name: 'Calendar shows every card due in the month, also beyond the loaded column page, without shifting days; filters, months and the drawer work', status: 'pass' });

  // Merged boards, then phones.
  const other = (await pool.query('SELECT id FROM columns WHERE board_id=$1 ORDER BY position LIMIT 1', [hiddenBoard.id])).rows[0].id;
  await call('owner', 'POST', `/api/v1/boards/${hiddenBoard.id}/cards`, { title: 'Other board card', columnId: other, priority: 'urgent', dueDate: `${current}-16`, expectedBoardVersion: 1 });
  await page.goto(`${WEB}/board?id=${board.id}&boards=${board.id},${hiddenBoard.id}&view=calendar`, { waitUntil: 'networkidle' });
  await expect(day(`${current}-16`).locator('.cal-card')).toHaveCount(2);
  await day(`${current}-16`).getByRole('button', { name: /^Other board card, .*Hidden board sentinel/ }).click();
  await expect(drawer).toHaveAccessibleName('Card details: Other board card');
  await drawer.getByRole('button', { name: 'Close card details', exact: true }).click();
  await page.goto(`${WEB}/board?id=${board.id}&boards=${board.id}&view=calendar`, { waitUntil: 'networkidle' });
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(calendar.locator('.cal-agenda section')).toHaveCount(2);
    await expect(calendar.locator('table')).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no sideways scrolling at ${width}px`);
  }
  await page.screenshot({ path: path.join(output, 'calendar-phone.png') });
  await expect(page.getByRole('group', { name: 'Layout', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByRole('group', { name: 'Layout', exact: true }).getByRole('button', { name: 'Board', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(calendar).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  observations.results.push({ name: 'Calendar covers merged boards, and is a day-by-day list on phones with the layout choice in View', status: 'pass' });

  // Checklists
  const id = cards[4].id;
  const saved = async () => (await pool.query('SELECT description,title,version FROM cards WHERE id=$1', [id])).rows[0];
  const patches = [];
  page.on('request', (request) => { if (request.method() === 'PATCH') patches.push(request.postDataJSON()); });
  const tile = page.locator(`[data-card-id="${id}"]`);
  await tile.getByRole('button', { name: 'Regression card 05', exact: true }).click();
  await drawer.getByRole('button', { name: 'Checklist', exact: true }).click();
  await expect(drawer.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  await expect(drawer.getByRole('textbox', { name: 'Description', exact: true })).toHaveCount(0);
  const entry = drawer.getByRole('textbox', { name: 'New checklist item', exact: true });
  await expect(entry).toBeFocused();
  await entry.press('Escape');
  await expect(drawer.getByRole('button', { name: 'Checklist', exact: true })).toBeFocused();
  await drawer.getByRole('button', { name: 'Checklist', exact: true }).click();
  await expect(entry).toBeFocused();
  for (const text of ['Buy paint', 'Call the printer', 'Mistake']) { await entry.fill(text); await entry.press('Enter'); await expect(entry).toHaveValue(''); }
  await entry.press('Escape');
  await expect(drawer.getByRole('button', { name: 'Add item', exact: true })).toBeFocused();
  await drawer.getByRole('button', { name: 'Remove item: Mistake', exact: true }).click();
  await drawer.getByRole('button', { name: 'Edit item: Buy paint', exact: true }).click();
  await drawer.getByRole('textbox', { name: 'Edit item: Buy paint', exact: true }).fill('Buy blue paint');
  await page.keyboard.press('Enter');
  await drawer.getByRole('button', { name: 'Description', exact: true }).click();
  const prose = drawer.getByRole('textbox', { name: 'Description', exact: true });
  await expect(prose).toBeFocused();
  await expect(prose).toHaveValue('');
  await prose.fill('Context for the team');
  await expect(drawer.getByRole('checkbox', { name: 'Buy blue paint', exact: true })).toBeVisible();
  await prose.fill('');
  await prose.press('Escape');
  await expect(drawer.getByRole('button', { name: 'Description', exact: true })).toBeFocused();
  assert.equal(patches.length, 0, 'changing items waits for Save changes');
  await drawer.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect.poll(async () => (await saved()).description).toBe('- [ ] Buy blue paint\n- [ ] Call the printer');
  await expect(drawer.getByRole('button', { name: /^(Save changes|Saving…|Try again)$/ })).toHaveCount(0);
  // A tick saves at once and alone: the unsaved title stays unsaved.
  const heading = drawer.getByRole('textbox', { name: 'Card title', exact: true });
  await heading.fill('Unsaved title');
  patches.length = 0;
  await drawer.getByRole('checkbox', { name: 'Buy blue paint', exact: true }).check();
  await expect.poll(async () => (await saved()).description).toBe('- [x] Buy blue paint\n- [ ] Call the printer');
  assert.deepEqual(patches.map((body) => Object.keys(body).sort()), [['description', 'expectedVersion']]);
  assert.equal((await saved()).title, 'Regression card 05');
  await expect(heading).toHaveValue('Unsaved title');
  await expect(drawer.getByText('Unsaved changes: title', { exact: true })).toBeVisible();
  await expect(drawer.getByText('1 of 2 done', { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(output, 'checklist.png') });
  await drawer.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(tile.getByText('Checklist: 1 of 2 done')).toHaveCount(1);
  // Someone else changes the description first: the tick is kept, nothing is overwritten.
  const now = await saved();
  await call('manager', 'PATCH', `/api/v1/cards/${id}`, { description: 'Rewritten by a colleague', expectedVersion: now.version });
  await drawer.getByRole('checkbox', { name: 'Call the printer', exact: true }).check();
  await expect(drawer.getByText('Someone else changed this card.', { exact: true })).toBeVisible();
  assert.equal((await saved()).description, 'Rewritten by a colleague');
  await expect(drawer.getByRole('checkbox', { name: 'Call the printer', exact: true })).toBeChecked();
  await drawer.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(drawer.getByText('Someone else changed this card.', { exact: true })).toHaveCount(0);
  await expect(drawer.getByText('Rewritten by a colleague', { exact: true })).toHaveCount(1);
  await expect(drawer.getByText('Rewritten by a colleague', { exact: true })).toBeVisible();
  observations.results.push({ name: 'Checklist items are added, edited, removed and ticked; a tick saves the description alone, keeps other unsaved edits and never overwrites a colleague', status: 'pass' });

  // Copy helpers
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB });
  const key = (await call('owner', 'GET', `/api/v1/cards/${id}`)).data.key;
  await cardAction(drawer, 'Copy card key');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(key);
  await cardAction(drawer, 'Copy branch name');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`${key.toLowerCase()}-regression-card-05`);
  await expect(page.getByText(`Branch name copied: ${key.toLowerCase()}-regression-card-05`)).toBeVisible();
  await drawer.getByRole('button', { name: 'Close card details', exact: true }).click();
  observations.results.push({ name: 'Card key and branch name are copied from the card menu', status: 'pass' });

  // Figma preview, with the real frame rule of the site policy on the page.
  const figma = cards[5];
  await call('owner', 'PATCH', `/api/v1/cards/${figma.id}`, { expectedVersion: 1, description: '- [ ] Check the header',
    documentLinks: [{ title: 'Home page', url: 'https://www.figma.com/design/AbC123dEf456GhI789jK/Home?node-id=1-2&t=private' }, { title: 'Plain page', url: 'https://example.com/page' }] });
  await page.route(`${WEB}/board?*`, async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': 'frame-src https://embed.figma.com' } });
  });
  blocked.length = 0;
  await page.goto(`${WEB}/board?id=${board.id}&card=${figma.id}`, { waitUntil: 'networkidle' });
  const show = drawer.getByRole('button', { name: 'Show preview of Home page', exact: true });
  await expect(show).toBeVisible();
  await expect(drawer.getByRole('button', { name: /preview of Plain page/ })).toHaveCount(0);
  await expect(drawer.locator('iframe')).toHaveCount(0);
  assert.ok(!blocked.some((href) => href.includes('figma')), 'nothing is asked of Figma before the click');
  await show.click();
  const address = 'https://embed.figma.com/design/AbC123dEf456GhI789jK?embed-host=flowboard&node-id=1-2';
  await expect(drawer.locator('iframe')).toHaveAttribute('src', address);
  assert.ok(!(await drawer.locator('iframe').getAttribute('sandbox')).includes('top-navigation'));
  await expect.poll(() => blocked.filter((href) => href.includes('figma'))).toEqual([address]);
  await expect(drawer.getByRole('link', { name: 'Open in Figma', exact: true })).toHaveAttribute('rel', 'noopener noreferrer');
  await page.screenshot({ path: path.join(output, 'figma-preview.png') });
  await drawer.getByRole('button', { name: 'Hide preview of Home page', exact: true }).click();
  await expect(drawer.locator('iframe')).toHaveCount(0);
  await context.close();
  observations.results.push({ name: 'Figma preview asks nothing of Figma before the click, then loads only the official embed address in a sandboxed frame', status: 'pass' });

  // A viewer sees the same, and can change nothing.
  const viewer = await open('viewer');
  await viewer.page.goto(`${WEB}/board?id=${board.id}&card=${figma.id}`, { waitUntil: 'networkidle' });
  const readOnly = viewer.page.getByRole('dialog', { name: /^Card details/ });
  await expect(readOnly.getByRole('checkbox', { name: 'Check the header', exact: true })).toBeDisabled();
  await expect(readOnly.getByRole('button', { name: /(Edit|Remove|Add) item/ })).toHaveCount(0);
  await expect(readOnly.getByRole('button', { name: 'Show preview of Home page', exact: true })).toBeVisible();
  await viewer.context.close();
  observations.results.push({ name: 'A Viewer reads checklists and previews without any way to change them', status: 'pass' });
  return fixture;
}
