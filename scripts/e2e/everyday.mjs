import { chooseValue } from './select-menu.mjs';
import assert from 'node:assert/strict';

/** Outlines while lists load, answers that show at once and come back when refused, Escape with Reduced Motion, and signing out everywhere. */
export async function everydayFlow({ browser, api, expect, observations }) {
  const { pool, people, project, board, cards, call } = await api.fixture();
  const base = 'http://127.0.0.1:44932';
  const version = (await pool.query('SELECT version FROM cards WHERE id=$1', [cards[0].id])).rows[0].version;
  await call('manager', 'PATCH', `/api/v1/cards/${cards[0].id}`, { expectedVersion: version, assigneeIds: [people.owner.user.id] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 844 }, reducedMotion: 'reduce' });
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === base ? route.continue() : route.abort()));
  await context.addCookies([{ name: 'flowboard_session', value: people.owner.session.id, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  try {
    const page = await context.newPage();
    /** Holds the next matching write, so the page is checked before the server has answered; then answers it or refuses it.
     *  The handler steps aside instead of being removed: removing it while another request is passing through makes Playwright handle that request twice and crash. */
    const hold = async (method, part) => {
      const gate = Promise.withResolvers(); const seen = Promise.withResolvers();
      const url = (u) => u.pathname.includes(part);
      let over = false;
      await page.route(url, async (route) => {
        if (over || route.request().method() !== method) return route.fallback();
        seen.resolve();
        if (await gate.promise) return route.fallback();
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'x', requestId: 'req_test' } }) });
      });
      return { seen: seen.promise, finish: async (allow) => { const answered = page.waitForResponse((r) => url(new URL(r.url())) && r.request().method() === method); gate.resolve(allow); await answered; over = true; } };
    };

    const tasks = await hold('GET', '/me/tasks');
    await page.goto(`${base}/my-tasks?project=${project.id}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('main .queue-list .list-loading')).toBeVisible({ timeout: 30_000 });
    await tasks.finish(true);
    await expect(page.locator('.list-loading')).toHaveCount(0);
    await expect(page.locator('.work-row')).toHaveCount(1);

    await page.goto(`${base}/inbox`, { waitUntil: 'networkidle', timeout: 60_000 });
    const row = page.locator('.thread-row');
    await expect(row).toHaveClass(/is-unread/);
    for (const allow of [false, true]) {
      const read = await hold('PATCH', '/notifications/');
      await row.click();
      await read.seen;
      await expect(row).not.toHaveClass(/is-unread/);
      await read.finish(allow);
      if (allow) await expect(row).not.toHaveClass(/is-unread/); else await expect(row).toHaveClass(/is-unread/);
    }

    await page.goto(`${base}/people?project=${project.id}`, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Manage members' }).click();
    const role = page.getByLabel('Role for Synthetic member', { exact: true });
    for (const allow of [false, true]) {
      const change = await hold('PATCH', '/members/');
      await chooseValue(role, 'viewer');
      await change.seen;
      await expect(role).toHaveAttribute('data-value', 'viewer');
      await change.finish(allow);
      await expect(role).toHaveAttribute('data-value', allow ? 'viewer' : 'member');
      await expect(role).toBeEnabled();
    }
    // The version is fresh again, so the next change works straight away.
    await chooseValue(role, 'member');
    await expect.poll(async () => (await pool.query('SELECT role FROM project_memberships WHERE project_id=$1 AND user_id=$2', [project.id, people.member.user.id])).rows[0].role).toBe('member');
    await page.getByRole('button', { name: 'Done', exact: true }).click();

    await page.goto(`${base}/board?id=${board.id}`, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.locator('.card-open').first().click();
    await expect(page.locator('.drawer.is-open')).toBeVisible();
    await expect(page.locator('.drawer')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.drawer')).toHaveCount(0);

    await page.goto(`${base}/settings?tab=account`, { waitUntil: 'networkidle', timeout: 60_000 });
    const everywhere = page.getByRole('button', { name: 'Sign out everywhere' });
    const refused = await hold('POST', '/session/logout-everywhere');
    await everywhere.click();
    await refused.seen; await refused.finish(false);
    await expect(page.getByText('We could not confirm this.')).toBeVisible();
    const sessions = async (who) => Number((await pool.query('SELECT count(*) AS n FROM sessions WHERE user_id=$1', [people[who].user.id])).rows[0].n);
    assert.equal(await sessions('owner'), 1);
    await everywhere.click();
    await expect(page).toHaveURL(/\/signin/);
    assert.deepEqual([await sessions('owner'), await sessions('manager')], [0, 1]);
  } finally { await context.close(); }
  observations.results.push({ name: 'List outlines, instant inbox and role changes with undo on refusal, Escape with Reduced Motion, sign out everywhere', status: 'pass' });
}
