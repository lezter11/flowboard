import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';

const WEB = 'http://127.0.0.1:44932', API = 'http://127.0.0.1:44931';

/** Connect a project, receive locally signed deliveries, see pull requests on a card. GitHub itself is never contacted. */
export async function githubFlow({ browser, api, expect, output, observations }) {
  const { project, board, cards, people, call, pool } = await api.fixture();
  const blocked = [];
  const open = async (role, options = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'en-GB', ...options });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
      blocked.push(url.href);
      return route.abort();
    });
    await context.addCookies([{ name: 'flowboard_session', value: people[role].session.id, domain: '127.0.0.1', path: '/', sameSite: 'Lax', httpOnly: true }]);
    return { context, page: await context.newPage() };
  };
  const settings = `${WEB}/settings?tab=integrations&project=${project.id}`;
  const previousOrigin = process.env.APP_ORIGIN;
  delete process.env.APP_ORIGIN;
  const owner = await open('owner');
  try {
    // Not ready: a calm sentence, no button, no error.
    const { page } = owner;
    const panel = page.locator('#github');
    await page.goto(settings, { waitUntil: 'networkidle', timeout: 60_000 });
    await expect(panel).toContainText('GitHub isn’t ready on this Flowboard yet.');
    await expect(panel.getByRole('button')).toHaveCount(0);

    process.env.APP_ORIGIN = 'https://flowboard.example';
    await page.reload({ waitUntil: 'networkidle' });
    await panel.getByLabel('Only these repositories (optional)').fill('not-a-repository');
    await panel.getByRole('button', { name: 'Connect GitHub', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('is not a repository');
    await panel.getByLabel('Only these repositories (optional)').fill('https://github.com/Acme/Website');
    await panel.getByRole('button', { name: 'Connect GitHub', exact: true }).click();
    const secretField = panel.getByLabel('Secret', { exact: true });
    await expect(secretField).toHaveValue(/^fbgh_[0-9a-f]{64}$/);
    const secret = await secretField.inputValue();
    const address = await panel.getByLabel('Webhook address', { exact: true }).inputValue();
    assert.match(address, /^https:\/\/flowboard\.example\/api\/v1\/webhooks\/github\/ghc_[0-9a-f-]{36}$/);
    await expect(panel).toContainText('Payload URL');
    await page.screenshot({ path: path.join(output, 'github-connect.png'), fullPage: true });
    assert.equal(await page.evaluate((value) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(value), secret), false, 'the secret is not stored in the browser');
    await page.reload({ waitUntil: 'networkidle' });
    await expect(panel.getByLabel('Webhook address', { exact: true })).toHaveValue(address);
    await expect(secretField).toHaveCount(0);

    const deliver = async (key, event, body) => {
      const raw = JSON.stringify(body);
      const response = await fetch(API + new URL(address).pathname, { method: 'POST', body: raw, headers: {
        'content-type': 'application/json', 'x-github-event': event, 'x-github-delivery': crypto.randomUUID(),
        'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', key).update(raw).digest('hex') } });
      return response.status;
    };
    const { rows: [{ key }] } = await pool.query("SELECT p.key_prefix || '-' || c.card_number AS key FROM cards c JOIN projects p ON p.id=c.project_id WHERE c.id=$1", [cards[0].id]);
    const pr = (number, action, extra = {}) => ({ action, number, repository: { id: 501, full_name: 'acme/website', private: true },
      pull_request: { number, html_url: `https://github.com/acme/website/pull/${number}`, title: `Pull request ${number} <b>title</b>`, body: null, state: 'open', merged: false, draft: false,
        updated_at: '2026-12-26T10:00:00Z', user: { login: 'octocat' }, head: { ref: `feat/${key.toLowerCase()}-login`, repo: { id: 501 } }, ...extra } });
    assert.equal(await deliver(secret, 'ping', { zen: 'x' }), 200);
    assert.equal(await deliver(secret, 'pull_request', pr(12, 'opened')), 200);
    assert.equal(await deliver(secret, 'pull_request', pr(13, 'opened', { draft: true, updated_at: '2026-12-26T09:00:00Z' })), 200);
    assert.equal(await deliver(secret, 'pull_request', pr(14, 'closed', { state: 'closed', updated_at: '2026-12-26T08:00:00Z' })), 200);
    assert.equal(await deliver(secret, 'pull_request', pr(12, 'closed', { state: 'closed', merged: true, updated_at: '2026-12-26T11:00:00Z' })), 200);

    // A viewer sees them on the card, as plain text, with safe links.
    const viewer = await open('viewer');
    await viewer.page.goto(`${WEB}/board?id=${board.id}&card=${cards[0].id}`, { waitUntil: 'networkidle', timeout: 60_000 });
    const drawer = viewer.page.getByRole('dialog', { name: /^Card details/ });
    const section = drawer.getByRole('region', { name: 'Pull requests' });
    await expect(section.getByRole('listitem')).toHaveCount(3);
    await expect(viewer.page.locator('.card-pull-chip')).toHaveCount(1);
    await expect(viewer.page.locator('.card-pull-chip')).toContainText('Merged · 3');
    await expect(section.locator('.pull-state')).toHaveText(['Merged', 'Draft', 'Closed']);
    const link = section.getByRole('link', { name: /pull request 12 in acme\/website, Merged/ });
    await expect(link).toHaveAttribute('href', 'https://github.com/acme/website/pull/12');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toContainText('Pull request 12 <b>title</b>');
    await section.scrollIntoViewIfNeeded();
    await viewer.page.screenshot({ path: path.join(output, 'github-card.png') });
    await viewer.page.setViewportSize({ width: 320, height: 700 });
    await section.scrollIntoViewIfNeeded();
    assert.ok(await viewer.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll at 320px');
    await viewer.page.screenshot({ path: path.join(output, 'github-card-320.png') });
    await viewer.page.setViewportSize({ width: 1440, height: 1000 });
    await drawer.getByRole('tab', { name: /Activity|History/ }).click();
    const merged = drawer.locator('.activity-item').filter({ hasText: 'merged pull request #12 for this card' });
    await expect(merged).toHaveCount(1);
    await expect(merged.locator('.history-head strong')).toHaveText('GitHub');
    // A viewer gets a linking hint but no project administration controls.
    const emptyKey = (await pool.query("SELECT p.key_prefix || '-' || c.card_number AS key FROM cards c JOIN projects p ON p.id=c.project_id WHERE c.id=$1", [cards[1].id])).rows[0].key;
    const pullsPath = `**/cards/${cards[1].id}/pull-requests`;
    await viewer.page.route(pullsPath, (route) => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }));
    await viewer.page.goto(`${WEB}/board?id=${board.id}&card=${cards[1].id}`, { waitUntil: 'networkidle' });
    await expect(viewer.page.getByRole('dialog', { name: /^Card details/ })).toBeVisible();
    await expect(viewer.page.getByRole('region', { name: 'Pull requests' })).toHaveCount(0);
    await expect(viewer.page.getByText('Couldn’t load pull requests.')).toBeVisible();
    await viewer.page.unroute(pullsPath);
    await viewer.page.locator('.card-pull-error').getByRole('button', { name: 'Try again' }).click();
    await expect(viewer.page.getByText(`Add ${emptyKey} to a pull request title to link it here.`)).toBeVisible();
    await viewer.page.goto(settings, { waitUntil: 'networkidle' });
    await expect(viewer.page.getByRole('heading', { name: 'Claude', exact: true })).toBeVisible();
    await expect(viewer.page.locator('#github')).toHaveCount(0);
    await viewer.context.close();

    // A manager replaces the secret, then disconnects.
    const manager = await open('manager', { colorScheme: 'dark' });
    await manager.page.goto(settings, { waitUntil: 'networkidle' });
    const managed = manager.page.locator('#github');
    await expect(managed).toContainText('A pull request was matched to a card.');
    await managed.getByRole('button', { name: 'Make a new secret', exact: true }).click();
    await manager.page.getByRole('dialog', { name: 'Make a new secret?' }).getByRole('button', { name: 'Make a new secret', exact: true }).click();
    await expect(managed.getByLabel('Secret', { exact: true })).toHaveValue(/^fbgh_/);
    const next = await managed.getByLabel('Secret', { exact: true }).inputValue();
    assert.notEqual(next, secret);
    // A refresh that fails, or says something else, leaves the secret on screen. (Polling stops after "not connected".)
    const state = `**/api/v1/projects/${project.id}/github`;
    for (const reply of [{ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'x', requestId: 'r' } } }, { status: 200, json: { data: { available: true, connection: null } } }]) {
      await manager.page.route(state, (route) => route.fulfill(reply));
      const answered = manager.page.waitForResponse((response) => response.url().endsWith(`/projects/${project.id}/github`), { timeout: 60_000 });
      await manager.page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await answered;
      await manager.page.unroute(state);
      await expect(managed.getByLabel('Secret', { exact: true })).toHaveValue(next);
    }
    await manager.page.reload({ waitUntil: 'networkidle' });
    await managed.getByRole('button', { name: 'Make a new secret', exact: true }).click();
    await manager.page.getByRole('dialog', { name: 'Make a new secret?' }).getByRole('button', { name: 'Make a new secret', exact: true }).click();
    const last = await managed.getByLabel('Secret', { exact: true }).inputValue();
    await manager.page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await manager.page.screenshot({ path: path.join(output, 'github-dark.png'), fullPage: true });
    await manager.page.setViewportSize({ width: 375, height: 800 });
    assert.ok(await manager.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll at 375px');
    await managed.scrollIntoViewIfNeeded();
    await manager.page.screenshot({ path: path.join(output, 'github-375.png') });
    assert.equal(await deliver(secret, 'ping', {}), 401);
    assert.equal(await deliver(last, 'ping', {}), 200);
    await managed.getByRole('button', { name: 'I saved it, hide it', exact: true }).click();
    await expect(managed.getByLabel('Secret', { exact: true })).toHaveCount(0);
    await managed.getByRole('button', { name: 'Disconnect', exact: true }).click();
    const ask = manager.page.getByRole('dialog', { name: 'Disconnect GitHub?' });
    await ask.getByRole('button', { name: 'Cancel', exact: true }).click();
    await managed.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await ask.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(managed.getByRole('button', { name: 'Connect GitHub', exact: true })).toBeVisible();
    assert.equal(await deliver(last, 'ping', {}), 401);
    assert.equal((await call('viewer', 'GET', `/api/v1/cards/${cards[0].id}/pull-requests`)).data.length, 3, 'cards keep what they had');
    await manager.context.close();
    assert.deepEqual(blocked, [], 'nothing outside this machine was requested');
    observations.results.push({ name: 'GitHub connects with a one-time secret, signed deliveries show pull requests on the card, and a new secret or a disconnect stops the old one', status: 'pass' });
  } finally {
    await owner.context.close();
    if (previousOrigin === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = previousOrigin;
  }
}
