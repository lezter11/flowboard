import { chooseValue, openChoices } from './select-menu.mjs';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startSyntheticApi } from './server.mjs';
import { sidebarFlow, sidebarRole } from './sidebar.mjs';
import { boardSteadyFlow } from './board-steady.mjs';
import { cardAction, pickOption } from './card-controls.mjs';
import { cardDrawerFlow } from './card-drawer.mjs';
import { searchPaletteFlow } from './search-palette.mjs';
import { touchDragFlow } from './touch-drag.mjs';
import { viewsFlow } from './views.mjs';
import { githubFlow } from './github.mjs';
import { everydayFlow } from './everyday.mjs';
import { practiceFlow } from './practice.mjs';
import { tourFlow } from './tour.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = process.env.FLOWBOARD_BROWSER_REPORT_DIR ?? path.join(root, 'artifacts/browser');
try { await fs.access(path.join(output, 'results.json')); throw new Error('Preserve prior browser evidence; choose a new FLOWBOARD_BROWSER_REPORT_DIR.'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await fs.mkdir(output, { recursive: true });
const { chromium, expect } = await import(process.env.FLOWBOARD_PLAYWRIGHT_MODULE ?? '@playwright/test');
const api = await startSyntheticApi();
let web, browser;
const observations = { kind: 'local synthetic diagnostic, not feature approval', results: [] };
try {
  const fixture = await api.fixture();
  web = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '-p', '44932', '-H', '127.0.0.1'], {
    cwd: path.join(root, 'apps/web'), env: { ...process.env, API_URL: 'http://127.0.0.1:44931',
      NEXT_DIST_DIR: process.env.NEXT_DIST_DIR ?? '.next', NEXT_EXPORT: 'false', NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const webLog = await fs.open(path.join(output, 'next.log'), 'w');
  web.stdout.on('data', (chunk) => void webLog.write(chunk));
  web.stderr.on('data', (chunk) => void webLog.write(chunk));
  const deadline = Date.now() + 90_000;
  while (true) {
    try { if ((await fetch('http://127.0.0.1:44932/signin')).ok) break; } catch {}
    if (Date.now() > deadline) throw new Error('Local Next startup deadline exceeded.');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const executablePath=process.env.FLOWBOARD_CHROME_EXECUTABLE ?? (process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':undefined);
  browser = await chromium.launch({ headless: true, ...(executablePath?{executablePath}:{}) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Kolkata' });
  const blockedOrigins = new Set();
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    blockedOrigins.add(url.origin);
    return route.abort();
  });
  await context.addCookies([{ name: 'flowboard_session', value: fixture.people.owner.session.id,
    domain: '127.0.0.1', path: '/', sameSite: 'Lax', httpOnly: true }]);
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:44932/board?id=${encodeURIComponent(fixture.board.id)}`, { waitUntil: 'networkidle', timeout: 60_000 });
  await page.getByText('Regression card 01', { exact: true }).first().waitFor({ timeout: 30_000 });
  observations.results.push({ name: 'Owner board with actual session and API', status: 'observed',
    firstCardVisible: true, finalSeededCardVisible: await page.getByText('Regression card 24', { exact: true }).count(),
    loadMoreControls: await page.getByRole('button', { name: /load more/i }).count() });
  await page.screenshot({ path: path.join(output, 'owner-board.png'), fullPage: true });
  // Right after a deploy a page can arrive before its files: the first load misses one, and the page recovers by itself.
  const early = await context.newPage();
  let missed = 0;
  await early.route(/\/_next\/static\/chunks\/main-app/, (route) => missed++ ? route.fallback() : route.fulfill({ status: 404, contentType: 'text/html', body: 'Not found' }));
  await early.goto(`http://127.0.0.1:44932/board?id=${encodeURIComponent(fixture.board.id)}`);
  await early.getByText('Regression card 01', { exact: true }).first().waitFor({ timeout: 45_000 });
  assert.ok(missed >= 2, 'the page loaded again by itself');
  assert.equal(await early.evaluate(() => sessionStorage.getItem('flowboard.start-retry.v1')), null);
  await early.close();
  observations.results.push({ name: 'A page that arrives before its files after a deploy loads by itself', status: 'pass' });
  // Filters, layout, card style and saved views live in two panels: Filter and View. Each helper opens the panel, acts and closes it.
  const pickFilter = async (group, choice) => {
    await page.getByRole('button', { name: /^Filter(,|$)/ }).click();
    await page.getByRole('group', { name: group, exact: true }).getByRole('radio', { name: choice }).check();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
  };
  const openSavedViews = async () => {
    await page.getByRole('button', { name: 'View', exact: true }).click();
    return page.getByRole('region', { name: 'Saved views', exact: true });
  };
  const chip = (label) => page.getByRole('button', { name: `Remove filter: ${label}`, exact: true });
  if (process.env.FLOWBOARD_BROWSER_BOARD_FLOWS === 'true') {
    const cardsPath=`/api/v1/boards/${fixture.board.id}/cards`;
    const continuation=page.waitForResponse(r=>new URL(r.url()).pathname===cardsPath && new URL(r.url()).searchParams.has('cursor'));
    await page.getByRole('button',{name:/load more/i}).first().click();
    assert.equal((await continuation).status(),200);
    await expect(page.getByText('Regression card 24',{exact:true})).toBeVisible();
    observations.results.push({name:'Column continuation loads the previously off-page 24th card',status:'pass'});
    const filtered=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/v1/boards/${fixture.board.id}` && new URL(r.url()).searchParams.get('titleQuery')==='Regression card 24');
    await page.getByRole('searchbox',{name:'Search cards'}).fill('Regression card 24');
    assert.equal((await filtered).status(),200);
    await expect(page.getByText('Regression card 24',{exact:true})).toBeVisible();
    await expect(page.getByText('Regression card 01',{exact:true})).toHaveCount(0);
    observations.results.push({name:'Server title search reaches a card beyond the initial page',status:'pass'});
    await page.getByRole('button',{name:'Clear search',exact:true}).click();
    await expect(page.getByText('Regression card 01',{exact:true})).toBeVisible();
    await boardSteadyFlow({ page, expect, fixture });
    observations.results.push({name:'The board keeps its place while filters load, Move waits, and Clear filters works where nothing matches',status:'pass'});
    await searchPaletteFlow({ page, expect, fixture });
    observations.results.push({name:'Quick search opens by shortcut and event, finds off-page cards by title and card ID, names what it searched and never covers unsaved work',status:'pass'});
    await cardDrawerFlow({ page, expect, fixture });
    observations.results.push({name:'The card opens with known details read-only, then description edits, unsaved markers and kept drafts work',status:'pass'});
    let creates=0;
    const recordCreate=r=>{if(r.method()==='POST' && new URL(r.url()).pathname===cardsPath)creates++;};page.on('request',recordCreate);
    const originalColumn=page.locator(`[data-column-id="${fixture.columns[0].id}"]`);
    await originalColumn.getByRole('button',{name:`Add a card to ${fixture.columns[0].name}`,exact:true}).click();
    await originalColumn.getByRole('textbox',{name:`New card title in ${fixture.columns[0].name}`,exact:true}).fill('Unsent draft across a column filter');
    await chooseValue(originalColumn.getByLabel('Priority'), 'urgent');
    await pickFilter('Column', new RegExp(`^${fixture.columns[1].name}$`));
    await expect(chip(fixture.columns[1].name)).toBeVisible();
    await expect(originalColumn).toHaveCount(0);
    await chip(fixture.columns[1].name).click();
    await expect(chip(fixture.columns[1].name)).toHaveCount(0);
    const draft=originalColumn.getByRole('textbox',{name:`New card title in ${fixture.columns[0].name}`,exact:true});
    if(!await draft.count())await originalColumn.getByRole('button',{name:`Add a card to ${fixture.columns[0].name}`,exact:true}).click();
    await expect(draft).toHaveValue('Unsent draft across a column filter');
    await expect(originalColumn.getByLabel('Priority')).toHaveAttribute('data-value', 'urgent');
    assert.equal(creates,0,'Filtering must not implicitly create the draft');page.off('request',recordCreate);
    await originalColumn.getByRole('button',{name:'Cancel',exact:true}).click();
    observations.results.push({name:'Unsent quick-add title and chosen priority survive column filter unmount without POST',status:'pass'});
    await originalColumn.getByRole('button',{name:`Add a card to ${fixture.columns[0].name}`,exact:true}).click();
    await draft.fill('Quick add first with assignee');
    await chooseValue(originalColumn.getByLabel('Priority'), 'high');
    const assignees = originalColumn.getByLabel('Assignees', { exact: true });
    await expect(assignees).toBeEnabled();
    await expect((await openChoices(assignees)).filter({ hasText: 'Synthetic viewer' })).toHaveCount(0);
    await chooseValue(assignees, fixture.people.manager.user.id);
    await chooseValue(assignees, fixture.people.member.user.id);
    await originalColumn.getByRole('button', { name: 'Remove Synthetic member', exact: true }).click();
    const create = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === cardsPath);
    await originalColumn.getByRole('button',{name:'Add card',exact:true}).click();
    const created = await create;
    assert.equal(created.status(), 201);
    assert.deepEqual((await created.json()).data.assigneeIds, [fixture.people.manager.user.id]);
    const firstCard = originalColumn.locator('[data-card-id]').first();
    await expect(firstCard).toContainText('Quick add first with assignee');
    await page.reload({ waitUntil: 'networkidle' });
    await expect(firstCard).toContainText('Quick add first with assignee');
    observations.results.push({name:'Quick add saves selected assignees and the new card persists at the top after reload',status:'pass'});
    await pickFilter('Priority', 'High');
    let savedViews = await openSavedViews();
    await savedViews.getByLabel('Save current filters').fill('High priority cards');
    await savedViews.getByRole('button', { name: 'Save view', exact: true }).click();
    await expect(savedViews.getByRole('status')).toHaveText('View saved.');
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByRole('button', { name: 'Filter', exact: true })).toBeVisible();
    await expect(chip('High priority')).toHaveCount(0);
    savedViews = await openSavedViews();
    await savedViews.getByRole('button', { name: 'High priority cards', exact: true }).click();
    await expect(chip('High priority')).toBeVisible();
    await expect(savedViews).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'View', exact: true })).toBeFocused();
    savedViews = await openSavedViews();
    await savedViews.getByRole('button', { name: 'Remove view High priority cards', exact: true }).click();
    await expect(savedViews.getByRole('status')).toHaveText('View removed.');
    await expect(savedViews.getByRole('button', { name: 'High priority cards', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(savedViews).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear all', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Filter', exact: true })).toBeFocused();
    observations.results.push({name:'Personal saved views persist across reload, reapply priority and can be removed',status:'pass'});
    const addedTitle = 'Quick add first with assignee';
    await originalColumn.getByRole('button', { name: addedTitle, exact: true }).click();
    const detail = page.getByRole('dialog', { name: /^Card details: / });
    await cardAction(detail, 'Mark as duplicate');
    const chooser = page.getByRole('dialog', { name: 'Mark as duplicate', exact: true });
    await chooser.getByRole('radio', { name: /Regression card 01/ }).check();
    await chooser.getByRole('button', { name: 'Mark as duplicate', exact: true }).click();
    await expect(detail.getByRole('link', { name: 'Open original: Regression card 01', exact: true })).toBeVisible();
    await detail.getByRole('button', { name: 'Close card details', exact: true }).click();
    await expect(originalColumn.getByRole('button', { name: addedTitle, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Board options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Duplicates', exact: true }).click();
    await page.getByRole('dialog', { name: 'Duplicates', exact: true })
      .getByRole('button', { name: new RegExp(addedTitle) }).click();
    await detail.getByRole('button', { name: 'Reopen card', exact: true }).click();
    await expect(detail.getByRole('button', { name: 'Reopen card', exact: true })).toHaveCount(0);
    await expect(detail.getByRole('combobox', { name: 'Priority', exact: true })).toBeEnabled();
    await detail.getByRole('button', { name: 'Close card details', exact: true }).click();
    await expect(originalColumn.getByRole('button', { name: addedTitle, exact: true })).toBeVisible();
    observations.results.push({name:'Mark as duplicate hides the card, links the original and reopens from Duplicates',status:'pass'});
    const updates = await context.newPage();
    await updates.goto('http://127.0.0.1:44932/settings', { waitUntil: 'networkidle' });
    const releaseTab = updates.getByRole('tab', { name: 'What’s new', exact: true });
    await releaseTab.click();
    await expect(updates).toHaveURL(/tab=releases/);
    const releasePanel = updates.getByRole('tabpanel', { name: 'What’s new', exact: true });
    await releasePanel.locator('summary').filter({hasText:'Card workflow improvements'}).click();
    await expect(releasePanel.getByRole('heading', { name: 'Mark as duplicate' })).toBeVisible();
    await expect(releasePanel.getByText(/select the original on the same board/)).toBeVisible();
    await releasePanel.locator('summary').filter({hasText:'Calendar, checklists and links to your tools'}).click();
    await expect(releasePanel.getByRole('heading', { name: 'Calendar view' })).toBeVisible();
    await updates.reload({ waitUntil: 'networkidle' });
    await expect(releaseTab).toHaveAttribute('aria-selected', 'true');
    await releasePanel.locator('summary').filter({hasText:'Card workflow improvements'}).click();
    await expect(releasePanel.getByRole('heading', { name: 'Personal saved views' })).toBeVisible();
    await updates.close();
    observations.results.push({name:'Settings What’s new opens, describes how to use features and survives a reload',status:'pass'});
    // CRD-09: dragging with a person selected. "Hidden" belongs to nobody, so the filter hides it.
    const [fromColumn, toColumn] = [fixture.columns[1], fixture.columns[2]];
    const seeded = {};
    for (const [title, column, mine] of [['Drag above', toColumn, true], ['Drag hidden', toColumn, false], ['Drag below', toColumn, true], ['Drag mover', fromColumn, true]]) {
      const version = Number((await api.pool.query('SELECT structure_version FROM boards WHERE id=$1', [fixture.board.id])).rows[0].structure_version);
      seeded[title] = (await fixture.call('owner', 'POST', `/api/v1/boards/${fixture.board.id}/cards`, {
        title, columnId: column.id, priority: 'low', assigneeIds: mine ? [fixture.people.member.user.id] : [], expectedBoardVersion: version,
      })).data.id;
    }
    const orderIn = async (column) => (await api.pool.query(`SELECT title FROM cards WHERE column_id=$1 AND state='active' ORDER BY position,id`, [column.id])).rows.map((row) => row.title);
    const lane = (column) => page.locator(`[data-column-id="${column.id}"]`);
    const dragCard = (title, column) => page.locator(`[data-card-id="${seeded[title]}"]`).dragTo(column);
    const moved = () => page.waitForResponse((r) => r.request().method() === 'POST' && /\/cards\/[^/]+\/move$/.test(new URL(r.url()).pathname));
    await page.reload({ waitUntil: 'networkidle' });
    await pickFilter('Assigned to', /Synthetic member/);
    await expect(lane(toColumn).locator('[data-card-id]')).toHaveCount(2);
    await page.screenshot({ path: path.join(output, 'filtered-drag.png'), fullPage: true });
    // Onto the top half of "Drag below": it lands directly above it, and the hidden card keeps its place.
    let saved = moved();
    await page.locator(`[data-card-id="${seeded['Drag mover']}"]`).dragTo(page.locator(`[data-card-id="${seeded['Drag below']}"]`), { targetPosition: { x: 40, y: 6 } });
    assert.equal((await saved).status(), 200);
    assert.deepEqual(await orderIn(toColumn), ['Drag above', 'Drag hidden', 'Drag mover', 'Drag below']);
    await expect(lane(toColumn).locator('.card-title')).toHaveText(['Drag above', 'Drag mover', 'Drag below']);
    // Into a column where nothing matches.
    saved = moved();
    await dragCard('Drag mover', lane(fromColumn).locator('.column-body'));
    assert.equal((await saved).status(), 200);
    assert.ok((await orderIn(fromColumn)).includes('Drag mover'));
    await expect(lane(fromColumn).locator('.card-title')).toHaveText(['Drag mover']);
    // Dropped where it already is: nothing is saved, so hidden cards are not reordered.
    let moves = 0;
    const countMoves = (r) => { if (r.method() === 'POST' && r.url().endsWith('/move')) moves++; };
    page.on('request', countMoves);
    const settled = page.locator(`[data-card-id="${seeded['Drag below']}"]`);
    const { height } = await settled.boundingBox();
    await settled.dragTo(settled, { sourcePosition: { x: 40, y: 6 }, targetPosition: { x: 40, y: height - 6 } });
    await page.waitForTimeout(700);
    page.off('request', countMoves);
    assert.equal(moves, 0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    assert.deepEqual(await orderIn(toColumn), ['Drag above', 'Drag hidden', 'Drag below']);
    await expect(chip('Synthetic member')).toBeVisible();
    // The same with two boards merged into one view.
    const boardUrl = page.url();
    await page.goto(`http://127.0.0.1:44932/board?id=${fixture.board.id}&boards=${fixture.board.id},${fixture.hiddenBoard.id}`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: '2 boards merged' })).toBeVisible();
    await pickFilter('Assigned to', /Synthetic member/);
    await expect(lane(toColumn).locator('[data-card-id]')).toHaveCount(2);
    saved = moved();
    await page.locator(`[data-card-id="${seeded['Drag mover']}"]`).dragTo(page.locator(`[data-card-id="${seeded['Drag below']}"]`), { targetPosition: { x: 40, y: 6 } });
    assert.equal((await saved).status(), 200);
    assert.deepEqual(await orderIn(toColumn), ['Drag above', 'Drag hidden', 'Drag mover', 'Drag below']);
    await page.goto(boardUrl, { waitUntil: 'networkidle' });
    await expect(page.getByText('Regression card 01', { exact: true }).first()).toBeVisible();
    observations.results.push({name:'With a person selected, cards drag between columns on one board and on merged boards, and hidden cards keep their order',status:'pass'});
  }
  await page.getByText('Regression card 01', { exact: true }).first().click();
  const drawer = page.getByRole('dialog').first();
  await drawer.waitFor({ timeout: 10_000 });
  await expect.poll(async () => {
    const bounds = await drawer.boundingBox();
    return !!bounds && bounds.x >= 0 && bounds.x + bounds.width <= 1441;
  }, { timeout: 10_000 }).toBe(true);
  observations.results.push({ name: 'Card detail dialog opens', status: 'observed', dialogs: await page.getByRole('dialog').count(),
    assignControls: await page.getByRole('button', { name: /assign/i }).count() });
  await page.screenshot({ path: path.join(output, 'owner-card.png'), fullPage: true });
  if (process.env.FLOWBOARD_BROWSER_FLOWS === 'true') {
    await drawer.getByText('Assign', { exact: true }).click();
    await drawer.getByRole('checkbox', { name: /Synthetic owner/ }).check();
    await drawer.getByText('Assign', { exact: true }).click();
    await pickOption(drawer, 'Priority', 'Urgent');
    await drawer.getByRole('button', { name: 'Due date', exact: true }).click();
    await drawer.getByLabel('Type a date', { exact: true }).fill('2026-12-15');
    await drawer.getByRole('button', { name: 'Apply', exact: true }).click();
    const save = drawer.getByRole('button', { name: 'Save changes', exact: true });
    await expect(save).toBeEnabled();
    const response = page.waitForResponse((r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/v1/cards/${fixture.cards[0].id}`);
    await save.click();
    assert.equal((await response).status(), 200);
    await expect(save).toHaveCount(0, { timeout: 15_000 });
    const saved = await api.pool.query('SELECT priority,due_date::text AS due FROM cards WHERE id=$1', [fixture.cards[0].id]);
    const assigned = await api.pool.query('SELECT user_id FROM card_assignees WHERE card_id=$1', [fixture.cards[0].id]);
    assert.equal(saved.rows[0].priority, 'urgent');
    assert.equal(saved.rows[0].due, '2026-12-15');
    assert.deepEqual(assigned.rows.map((r) => r.user_id), [fixture.people.owner.user.id]);
    observations.results.push({ name: 'Owner self-assignment/priority/date Save reaches real PostgreSQL', status: 'pass' });

    const commentPath = `/api/v1/cards/${fixture.cards[0].id}/comments`;
    let dropped = false;
    const keys = [];
    const routeFailures = [];
    await page.route(`**${commentPath}`, async (route) => {
      try {
        if (route.request().method() !== 'POST') return await route.continue();
        keys.push(route.request().headers()['idempotency-key']);
        const result = await route.fetch();
        if (!dropped && result.status() === 201) { dropped = true; return await route.abort('failed'); }
        return await route.fulfill({ response: result });
      } catch (error) {
        routeFailures.push(error.name);
        await route.abort('failed').catch(() => {});
      }
    });
    const text = `Browser response-loss comment ${crypto.randomUUID()}`;
    await drawer.getByRole('combobox', { name: 'Write a comment', exact: true }).fill(text);
    await drawer.getByRole('button', { name: 'Post comment', exact: true }).click();
    const replayResponse = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === commentPath);
    await drawer.getByRole('button', { name: 'Try again', exact: true }).click({ timeout: 15_000 });
    assert.equal((await replayResponse).status(), 201);
    await expect(drawer.getByRole('button', { name: 'Post comment', exact: true })).toBeVisible();
    await expect(drawer.getByText(text, { exact: true })).toBeVisible({ timeout: 15_000 });
    const comments = await api.pool.query('SELECT id FROM comments WHERE card_id=$1 AND body=$2', [fixture.cards[0].id, text]);
    assert.equal(comments.rowCount, 1);
    assert.ok(dropped && keys.length === 2 && keys[0] === keys[1]);
    observations.results.push({ name: 'Comment committed response loss then original-key retry has one effect', status: 'pass' });
    await page.unrouteAll({ behavior: 'wait' });
    assert.equal(routeFailures.length, 0);
    const article = drawer.getByRole('article', { name: /Comment by Synthetic owner/ }).filter({ hasText: text });
    await article.getByRole('button', { name: 'Edit your comment', exact: true }).click();
    const edit = drawer.getByRole('region', { name: 'Edit your comment', exact: true });
    await edit.getByRole('combobox', { name: 'Edit your comment', exact: true }).fill(`${text} edited`);
    await edit.getByRole('button', { name: 'Save comment', exact: true }).click();
    await expect(drawer.getByText(`${text} edited`, { exact: true })).toBeVisible();
    observations.results.push({ name: 'Author edits own comment through real API', status: 'pass' });
    await page.screenshot({ path: path.join(output, 'comment-flows.png'), fullPage: true });

    const approval = async () => (await api.pool.query('SELECT approval FROM cards WHERE id=$1', [fixture.cards[0].id])).rows[0].approval;
    await drawer.getByRole('button', { name: 'Approval', exact: true }).click();
    await drawer.getByRole('radio', { name: /Synthetic member/ }).check();
    await drawer.getByRole('button', { name: 'Send request', exact: true }).click();
    const review = drawer.getByRole('region', { name: 'Approval', exact: true });
    await expect(review.getByText('Awaiting approval', { exact: true })).toBeVisible();
    await expect(review.getByText(/due date or links cancels this approval/)).toBeVisible();
    await pickOption(drawer, 'Priority', 'High');
    await drawer.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(review.getByText(/The card changed, so the approval from Synthetic member.* was cancelled/)).toBeVisible();
    assert.equal(await approval(), null);
    await page.screenshot({ path: path.join(output, 'approval-cancelled.png'), fullPage: true });
    await review.getByRole('button', { name: 'Ask again', exact: true }).click();
    await expect(review.getByText('Awaiting approval', { exact: true })).toBeVisible();
    assert.equal((await approval()).approverId, fixture.people.member.user.id);
    await api.pool.query(`UPDATE cards SET approval=jsonb_set(approval,'{status}','"changes"'),version=version+1 WHERE id=$1`, [fixture.cards[0].id]);
    await expect(review.getByText('Changes requested', { exact: true })).toBeVisible({ timeout: 40_000 });
    await page.screenshot({ path: path.join(output, 'approval-changes.png'), fullPage: true });
    await review.getByRole('button', { name: 'Ask again', exact: true }).click();
    await expect(review.getByText('Awaiting approval', { exact: true })).toBeVisible();
    assert.equal((await approval()).status, 'pending');
    observations.results.push({ name: 'An edit cancels an approval, says so, and Ask again reuses the reviewer', status: 'pass' });
  }
  if(process.env.FLOWBOARD_BROWSER_EXTENDED==='true') {
    // Read-only DOM inspection verifies the real portal/inert/focus behavior.
    assert.equal(await drawer.evaluate(element=>!!document.querySelector('main')?.closest('[inert]') && !element.closest('[inert]')),true);
    for(let i=0;i<15;i++){await page.keyboard.press('Tab');assert.equal(await drawer.evaluate(element=>element.contains(document.activeElement)),true);}
    observations.results.push({name:'Drawer portal makes background inert and keeps keyboard focus inside',status:'pass'});
    await page.setViewportSize({width:360,height:800});
    await expect.poll(async()=>{const r=await drawer.boundingBox();return !!r&&r.x>=0&&r.x+r.width<=361;}).toBe(true);
    assert.equal(await drawer.evaluate(element=>element.scrollWidth<=element.clientWidth+1),true);
    await page.screenshot({path:path.join(output,'narrow-card.png'),fullPage:true});
    observations.results.push({name:'Card detail fits a360px viewport without its own horizontal overflow',status:'pass'});
    await page.setViewportSize({width:1440,height:1000});
    await drawer.getByRole('button',{name:'Close card details',exact:true}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button',{name:'Move card: Regression card 01',exact:true}).click();
    const moveDialog=page.getByRole('dialog',{name:'Move card',exact:true});
    await moveDialog.locator(`input[value="${fixture.columns[1].id}"]`).check();
    await chooseValue(moveDialog.getByLabel('Position',{exact:true}), 'last');
    const moved=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname===`/api/v1/cards/${fixture.cards[0].id}/move`);
    await moveDialog.getByRole('button',{name:'Move card',exact:true}).click();assert.equal((await moved).status(),200);
    await expect(moveDialog).toHaveCount(0);
    assert.equal((await api.pool.query('SELECT column_id FROM cards WHERE id=$1',[fixture.cards[0].id])).rows[0].column_id,fixture.columns[1].id);
    const undone=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname===`/api/v1/cards/${fixture.cards[0].id}/move-undo`);
    await page.getByRole('button',{name:'Undo',exact:true}).click();assert.equal((await undone).status(),200);
    assert.equal((await api.pool.query('SELECT column_id FROM cards WHERE id=$1',[fixture.cards[0].id])).rows[0].column_id,fixture.columns[0].id);
    observations.results.push({name:'Click Move and dedicated Undo restore the actual original populated column',status:'pass'});
    const manage=page.getByRole('button',{name:'Manage',exact:true});
    await expect(manage).toHaveAttribute('aria-expanded','false');await manage.click();
    await page.getByRole('link',{name:'Settings',exact:true}).click();
    await page.getByRole('tab',{name:'Workspace',exact:true}).click();
    const name=page.getByRole('textbox',{name:'Workspace name',exact:true});await expect(name).toBeVisible();
    const originalName=await name.inputValue();await name.fill('Unsent workspace browser traversal draft');
    await page.goBack();await expect(page.getByText('Regression card 01',{exact:true}).first()).toBeVisible();
    await page.goForward();await page.getByRole('tab',{name:'Workspace',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'Workspace name',exact:true})).toHaveValue('Unsent workspace browser traversal draft');
    assert.equal((await api.pool.query('SELECT name FROM workspaces WHERE id=$1',[fixture.project.workspaceId])).rows[0].name,originalName);
    await page.getByRole('button',{name:'Discard workspace changes',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'Workspace name',exact:true})).toHaveValue(originalName);
    observations.results.push({name:'Native Back/Forward restores the unsent workspace draft with no database write; explicit Discard clears it',status:'pass'});
  }
  if (process.env.FLOWBOARD_BROWSER_EXTENDED === 'true') {
    // An emulated phone with its own project, so earlier flows cannot affect the order of the cards.
    const own = await api.fixture();
    const phone = await browser.newContext({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true });
    await phone.route('**/*', (route) => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    await phone.addCookies([{ name: 'flowboard_session', value: own.people.member.session.id, domain: '127.0.0.1', path: '/', sameSite: 'Lax', httpOnly: true }]);
    const touch = await phone.newPage();
    await touch.goto(`http://127.0.0.1:44932/board?id=${encodeURIComponent(own.board.id)}`, { waitUntil: 'networkidle' });
    await touchDragFlow({ page: touch, expect, columns: own.columns, titles: ['Regression card 01', 'Regression card 02', 'Regression card 03'],
      orderIn: async (column) => (await api.pool.query("SELECT title FROM cards WHERE column_id=$1 AND state='active' ORDER BY position,id", [column.id])).rows.map((row) => row.title) });
    assert.equal(await touch.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, 'the page itself never scrolls sideways');
    await phone.close();
    observations.results.push({ name: 'Emulated phone: swiping scrolls, tapping opens, and press-and-hold moves a card within and between columns', status: 'pass' });
  }
  if (process.env.FLOWBOARD_BROWSER_ROLE_FLOWS === 'true') {
    const base = 'http://127.0.0.1:44932';
    {
      const { project, board, hiddenBoard, people, call } = await api.fixture();
      const other = (await call('owner', 'POST', '/api/v1/projects', { name: 'Starting project' })).data;
      const third = (await call('owner', 'POST', `/api/v1/projects/${project.id}/boards`, { name: 'Design' })).data;
      const invited = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      await invited.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
      const tab = await invited.newPage();
      const signInAs = async role => {
        await invited.addCookies([{ name: 'flowboard_session', value: people[role].session.id,
          domain: '127.0.0.1', path: '/', sameSite: 'Lax', httpOnly: true }]);
      };
      const openInvite = async id => {
        await tab.goto(`${base}/people?project=${id}`, { waitUntil: 'networkidle' });
        await tab.locator('.people-actions').getByRole('button', { name: 'Invite people' }).click();
      };
      const picker = tab.getByRole('group', { name: 'Boards', exact: true });
      const option = name => picker.getByRole('checkbox', { name, exact: true });
      await signInAs('owner');
      await openInvite(other.id);
      await tab.getByLabel('Email addresses').fill(people.outsider.user.email);
      await chooseValue(tab.getByRole('combobox', { name: 'Project', exact: true }), project.id);
      await option(third.name).check();
      await option(board.name).check();
      await expect(option(hiddenBoard.name)).not.toBeChecked();
      await tab.screenshot({ path: path.join(output, 'invite-boards.png') });
      const created = tab.waitForResponse(response => response.url().endsWith(`/projects/${project.id}/invitations`) && response.request().method() === 'POST');
      await tab.getByRole('button', { name: 'Create invitation', exact: true }).click();
      const response = await created;
      assert.equal(response.status(), 201);
      const { token } = (await response.json()).data;
      assert.ok(token);
      await expect(tab.getByText(`${board.name}, ${third.name}`, { exact: true })).toBeVisible();
      await expect(tab.getByRole('textbox', { name: 'Invitation link' })).toBeInViewport();
      await tab.screenshot({ path: path.join(output, 'invite-sent.png') });
      await signInAs('outsider');
      await tab.goto(`${base}/invitations/accept?token=${encodeURIComponent(token)}`);
      await tab.getByRole('button', { name: 'Accept invitation' }).click();
      await tab.waitForURL(url => url.pathname === '/board' && url.searchParams.get('id') === board.id);
      const sidebar = tab.locator('#rail').getByRole('region', { name: `${project.name} boards`, exact: true });
      await expect(sidebar.locator('a[href^="/board?"]')).toHaveCount(2);
      for (const item of [board, third]) await expect(sidebar.getByRole('link', { name: item.name, exact: true })).toBeVisible();
      await expect(sidebar.getByText(hiddenBoard.name, { exact: true })).toHaveCount(0);
      await tab.screenshot({ path: path.join(output, 'invite-landed.png') });
      await signInAs('manager');
      await openInvite(project.id);
      await expect(option(board.name)).toBeVisible();
      await expect(option(hiddenBoard.name)).toHaveCount(0);
      await expect(option(third.name)).toHaveCount(0);
      await invited.close();
      observations.results.push({ name: 'Owner selects two of three boards in another project, invitee lands on the first and sees both, manager can offer only their own board', status: 'pass' });
    }
    await sidebarFlow({ page, expect, fixture, base, output });
    observations.results.push({ name: 'Sidebar opens boards, adds a card with N, keeps the project on Inbox, leaves a merged view and lets one-letter keys be turned off', status: 'pass' });
    for (const role of ['owner','manager','member','viewer']) {
      const isolated=await browser.newContext({viewport:{width:1440,height:1000}});
      await isolated.route('**/*',route=>['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());
      await isolated.addCookies([{name:'flowboard_session',value:fixture.people[role].session.id,domain:'127.0.0.1',path:'/',sameSite:'Lax',httpOnly:true}]);
      const tab=await isolated.newPage();let directoryRequests=0;
      tab.on('request',r=>{if(new URL(r.url()).pathname===`/api/v1/projects/${fixture.project.id}/members`)directoryRequests++;});
      await tab.goto(`http://127.0.0.1:44932/people?project=${encodeURIComponent(fixture.project.id)}`,{waitUntil:'networkidle'});
      if (['owner','manager'].includes(role)) {
        await expect(tab.getByRole('heading',{name:'Project team',exact:true})).toBeVisible();
        await expect(tab.getByText('Synthetic member',{exact:true})).toBeVisible();
        assert.ok(directoryRequests>0);
      } else {
        await expect(tab.getByRole('heading',{name:'People unavailable',exact:true})).toBeVisible();
        await expect(tab.getByText('Synthetic owner',{exact:true})).toHaveCount(0);
        assert.equal(directoryRequests,0,'Unauthorized UI must not fetch full directory');
        await tab.goto(`http://127.0.0.1:44932/board?id=${fixture.board.id}`,{waitUntil:'networkidle'});
        await tab.getByText('Regression card 01',{exact:true}).first().click();
        const details=tab.getByRole('dialog').first();await expect(details.getByText('Synthetic full card description',{exact:true})).toBeVisible();
        if(role==='viewer') await expect(details.getByRole('button',{name:'Save changes',exact:true})).toHaveCount(0);
        else {
          await details.getByText('Assign',{exact:true}).click();
          await expect(details.getByRole('checkbox',{name:/Synthetic member/})).toBeVisible();
        }
      }
      await sidebarRole({ page: tab, expect, fixture, base, role });
      observations.results.push({name:`${role}: People directory rule, permitted board access and sidebar items`,status:'pass',directoryRequests});
      await isolated.close();
    }
  }
  if (process.env.FLOWBOARD_BROWSER_BOARD_FLOWS === 'true') await viewsFlow({ browser, api, expect, output, observations });
  if (process.env.FLOWBOARD_BROWSER_BOARD_FLOWS === 'true') await githubFlow({ browser, api, expect, output, observations });
  await tourFlow({ browser, api, expect, observations });
  await everydayFlow({ browser, api, expect, observations });
  await practiceFlow({ browser, api, expect, output });
  observations.results.push({ name: 'Sample-project walkthrough: create, skip through, delete the sample only', status: 'pass' });
  observations.blockedExternalOrigins = [...blockedOrigins];
  observations.browser = await browser.version();
  observations.runStatus = 'passed';
  console.log(JSON.stringify(observations));
} catch(error) {
  observations.runStatus='failed';
  observations.failure={name:error.name,message:String(error.message).split('\n')[0].slice(0,500)};
  throw error;
} finally {
  if (browser) await browser.close();
  if (web) {
    web.kill('SIGTERM');
    await new Promise((resolve) => {
      if (web.exitCode !== null) return resolve();
      web.once('exit', resolve);
      setTimeout(() => { if (web.exitCode === null) web.kill('SIGKILL'); resolve(); }, 5000).unref();
    });
  }
  await api.close();
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(observations, null, 2) + '\n');
}
