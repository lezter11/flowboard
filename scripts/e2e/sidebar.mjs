import assert from 'node:assert/strict';
import { chooseValue } from './select-menu.mjs';

/** Sidebar: boards under the project, New card and its N key, the last project kept on Inbox, and Manage only for people who manage that project. */
export async function sidebarFlow({ page, expect, fixture, base, output }) {
  const rail = page.locator('#rail');
  const title = page.locator('#boardTitle');
  const quickAdd = page.getByRole('textbox', { name: /^New card title in / });
  const board = (name) => rail.getByRole('link', { name, exact: true });
  await page.goto(`${base}/board?id=${fixture.board.id}&boards=${fixture.board.id}`, { waitUntil: 'networkidle' });
  const projects = rail.getByRole('region', { name: 'Projects', exact: true });
  await expect(projects.getByRole('link', { name: fixture.project.name, exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(projects.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/projects?new=1');
  await expect(projects.getByRole('link', { name: 'All projects' })).toHaveAttribute('href', '/projects');
  const options = page.getByRole('button', { name: 'Board options', exact: true });
  await expect(options).toBeVisible();
  {
    const session = '**/api/v1/session';
    const projectIds = Array.from({ length: 8 }, () => crypto.randomUUID());
    await page.route(session, async route => {
      const response = await route.fetch();
      const body = await response.json();
      const [project] = body.data.accessibleProjects;
      for (let i = 0; i < 8; i++) {
        body.data.accessibleProjects.push({ ...project, id: projectIds[i], name: 'Alpha ' + i,
          isOwned: i !== 7, role: i === 7 ? 'viewer' : 'owner' });
      }
      await route.fulfill({ response, json: body });
    });
    const boardList = '**/api/v1/projects/' + fixture.project.id + '/boards';
    await page.route(boardList, async route => {
      const response = await route.fetch();
      const body = await response.json();
      for (let i = 0; i < 20; i++) {
        body.data.push({ ...body.data[0], id: crypto.randomUUID(), name: 'Extra board ' + i });
      }
      await route.fulfill({ response, json: body });
    });
    await page.reload({ waitUntil: 'networkidle' });
    await expect(projects.locator('.rail-projects > ul > li')).toHaveCount(6);
    await expect(projects.getByRole('link', { name: 'All projects, 3 more', exact: true })).toHaveAttribute('href', '/projects');
    await expect(projects.locator('.rail-all-more')).toHaveText('+3');
    await expect(projects.getByRole('region', { name: 'Shared with you' }).getByRole('link', { name: 'Alpha 7' })).toBeVisible();
    await expect(projects.getByRole('region', { name: 'Yours' }).getByRole('link', { name: fixture.project.name })).toHaveAttribute('aria-current', 'true');
    const before = page.url();
    const sharedList = '**/api/v1/projects/' + projectIds[7] + '/boards';
    const release = Promise.withResolvers();
    await page.route(sharedList, async route => {
      await release.promise;
      await route.fulfill({ json: { data: [] } });
    });
    await expect(board('Alpha 7')).toHaveAttribute('href', '/project?id=' + projectIds[7] + '&openBoard=1');
    await board('Alpha 7').press('ArrowDown');
    const toggle = projects.getByRole('button', { name: 'Show boards in Alpha 7' });
    await expect(toggle).toBeFocused();
    await toggle.press('Space');
    await expect(projects.getByRole('status')).toContainText(['Loading boards…']);
    release.resolve();
    await expect(projects.getByRole('status')).toContainText(['No open boards available to you.']);
    const shared = projects.getByRole('region', { name: 'Alpha 7 boards' });
    await expect(shared.getByRole('link', { name: 'Overview' })).toBeVisible();
    await expect(shared.getByRole('button', { name: 'New board' })).toHaveCount(0);
    await expect(shared.locator('[data-tour]')).toHaveCount(0);
    for (const target of ['overview', 'boards', 'create-board']) {
      await expect(projects.locator('[data-tour="' + target + '"]')).toHaveCount(0);
    }
    // Opening one project closes the others.
    await expect(board(fixture.board.name)).toHaveCount(0);
    await expect(projects.locator('.project-toggle[aria-expanded="true"]')).toHaveCount(1);
    await expect(page).toHaveURL(before);
    if (output) await page.screenshot({ path: output + '/one-open.png' });
    await page.reload({ waitUntil: 'networkidle' });
    await expect(projects.getByRole('button', { name: 'Hide boards in Alpha 7' })).toHaveAttribute('aria-expanded', 'true');
    await projects.getByRole('button', { name: 'Hide boards in Alpha 7' }).click();
    await page.unroute(sharedList);
    const failedList = '**/api/v1/projects/' + projectIds[0] + '/boards';
    await page.route(failedList, route => route.fulfill({ status: 503, json: {} }));
    await projects.getByRole('button', { name: 'Show boards in Alpha 0' }).click();
    await expect(projects.getByRole('status')).toContainText(['Couldn’t load boards.']);
    await expect(board('Alpha 0')).toHaveAttribute('href', '/project?id=' + projectIds[0]);
    await projects.getByRole('button', { name: 'Hide boards in Alpha 0' }).click();
    await page.unroute(failedList);
    // Reaching that arrow scrolled the list; the checks below start from the top.
    await projects.getByRole('button', { name: 'Show boards in ' + fixture.project.name }).click();
    for (const target of ['overview', 'boards', 'create-board']) {
      await expect(projects.locator('[data-tour="' + target + '"]')).toHaveCount(1);
    }
    await rail.locator('.rail-nav').evaluate(el => el.scrollTop = 0);
    const collapse = rail.getByRole('button', { name: 'Collapse sidebar to icons' });
    for (const width of [1440, 1024, 390, 320, 421]) {
      await page.setViewportSize({ width, height: width > 768 ? 800 : 740 });
      if (width <= 768) {
        await expect(options).toBeInViewport();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'board scrolls sideways at ' + width);
        await page.getByRole('button', { name: 'Regression card 01', exact: true }).first().click();
        const actions = page.getByRole('button', { name: 'More card actions', exact: true });
        await expect(actions).toBeInViewport();
        const box = await actions.boundingBox();
        assert.ok(box.height >= 44 && box.width >= 44);
        await page.getByRole('button', { name: 'Close card details' }).click();
        await expect(options).toBeInViewport();
        const size = await options.boundingBox();
        assert.ok(size.height >= 44 && size.width >= 44);
        await expect(options).toHaveAttribute('data-tooltip', 'Board options');
        await page.getByRole('button', { name: 'Show navigation', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Main navigation' })).toBeVisible();
      }
      await expect(board(fixture.board.name)).toBeVisible();
      await expect(board(fixture.board.name)).toBeInViewport({ ratio: 1 });
      const lists = rail.locator('.rail-nav');
      assert.ok(await lists.evaluate(el => el.scrollHeight > el.clientHeight));
      await board('Extra board 19').scrollIntoViewIfNeeded();
      await expect(board('Extra board 19')).toBeInViewport();
      assert.ok(await lists.evaluate(el => el.scrollTop > 0));
      // Sticky project name row and heading All projects link stay reachable while scrolling boards.
      const stickyBox = await projects.locator('.project-row').first().boundingBox();
      const listsBox = await lists.boundingBox();
      const headBox = await projects.locator('.rail-projects-heading').boundingBox();
      assert.ok(stickyBox && listsBox && headBox && Math.abs(headBox.y - listsBox.y) <= 2 && Math.abs(stickyBox.y - headBox.y - headBox.height) <= 2, 'heading and project row stay sticky at ' + width);
      assert.equal(await rail.locator('.rail-lists').evaluate(el => getComputedStyle(el).overflowY), 'visible');
      await expect(projects.getByRole('link', { name: 'All projects' })).toBeInViewport();
      await expect(projects.getByRole('link', { name: 'New project' })).toBeInViewport();
      await rail.getByRole('button', { name: 'Manage', exact: true }).scrollIntoViewIfNeeded();
      await expect(rail.getByRole('button', { name: 'Manage', exact: true })).toBeInViewport();
      await expect(rail.locator('.rail-user')).toBeInViewport();
      await lists.evaluate(el => el.scrollTop = 0);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
        if (output) await page.screenshot({ path: output + '/' + width + '-' + theme + '.png' });
      }
      if (width <= 768) await page.keyboard.press('Escape');
      if (width === 1440) {
        await collapse.click();
        await expect(collapse).toHaveAttribute('aria-pressed', 'true');
        await expect(projects.locator('.project-toggle')).toHaveCount(0);
        await expect(board(fixture.board.name)).toBeVisible();
        await expect(rail.getByRole('link', { name: 'Trash', exact: true })).toBeVisible();
        await expect(projects.getByRole('link', { name: 'New project' })).toBeVisible();
        const avatarMarks = await projects.locator('.rail-projects .workspace-avatar').allInnerTexts();
        assert.equal(avatarMarks.length, 6);
        assert.equal(new Set(avatarMarks).size, 6, 'project marks must be distinct in mini mode: ' + avatarMarks.join(','));
        assert.ok(avatarMarks.includes('A0') && avatarMarks.includes('A1') && avatarMarks.includes('A7'), 'expected A0, A1, A7 in ' + avatarMarks.join(','));
        assert.ok(await lists.evaluate(el => el.scrollWidth <= el.clientWidth));
        if (output) await page.screenshot({ path: output + '/mini.png' });
        await projects.getByRole('link', { name: 'All projects' }).press('ArrowDown');
        await expect(projects.getByRole('link', { name: 'New project' })).toBeFocused();
        await lists.evaluate(el => el.scrollTop = 0);
        await collapse.click();
      }
    }
    await page.unroute(session);
    await page.unroute(boardList);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.reload({ waitUntil: 'networkidle' });
  }
  await options.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Edit columns' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options).toBeFocused();
  await expect(board(fixture.board.name)).toHaveAttribute('aria-current', 'page');

  // New board dialog heading names the project.
  await rail.getByRole('button', { name: 'New board', exact: true }).click();
  const newBoardDialog = page.getByRole('dialog', { name: 'New board in ' + fixture.project.name, exact: true });
  await expect(newBoardDialog.getByRole('heading', { name: `New board in ${fixture.project.name}`, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(newBoardDialog).toHaveCount(0);

  // An older schema must leave the rest of navigation usable.
  const pinList = '**/api/v1/me/pinned-boards';
  await page.route(pinList, route => route.fulfill({ json: { data: { available: false, boards: [] } } }));
  await page.reload({ waitUntil: 'networkidle' });
  const pinControl = projects.getByRole('button', { name: 'Pin ' + fixture.board.name, exact: true });
  await expect(pinControl).toBeDisabled();
  await expect(pinControl).toHaveAttribute('aria-description', 'Coming soon');
  await options.click();
  await expect(page.getByRole('menuitem', { name: /Pin board.*Coming soon/ })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await page.unroute(pinList);
  await page.reload({ waitUntil: 'networkidle' });

  // Pin from the sidebar board row, reload to verify sync, open in one click, then unpin from Board options.
  const pinRowBtn = projects.getByRole('button', { name: `Pin ${fixture.board.name}`, exact: true });
  await pinRowBtn.focus();
  const pinSaved = page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === `/api/v1/me/pinned-boards/${fixture.board.id}`);
  await pinRowBtn.click();
  assert.equal((await pinSaved).status(), 200);
  const pinnedSection = rail.getByRole('region', { name: 'Pinned', exact: true });
  await expect(pinnedSection).toBeVisible();
  const pinnedLink = pinnedSection.getByRole('link', { name: `${fixture.board.name} in ${fixture.project.name}`, exact: true });
  await expect(pinnedLink).toBeVisible();
  assert.ok(await rail.evaluate(() => {
    const pin = document.querySelector('.rail-pinned');
    const proj = document.querySelector('.rail-projects-shell');
    return Boolean(pin && proj && (pin.compareDocumentPosition(proj) & Node.DOCUMENT_POSITION_FOLLOWING));
  }), 'Pinned section must appear above Projects');
  await page.reload({ waitUntil: 'networkidle' });
  await expect(pinnedLink).toBeVisible();
  await board(fixture.hiddenBoard.name).click();
  await expect(title).toHaveText(fixture.hiddenBoard.name);
  await expect(pinnedLink).toHaveAttribute('href', '/board?id=' + fixture.board.id + '&boards=' + fixture.board.id);
  await pinnedLink.click();
  await expect(title).toHaveText(fixture.board.name);
  await options.click();
  const unpinSaved = page.waitForResponse(r => r.request().method() === 'DELETE' && new URL(r.url()).pathname === `/api/v1/me/pinned-boards/${fixture.board.id}`);
  await page.getByRole('menuitem', { name: 'Unpin board', exact: true }).click();
  assert.equal((await unpinSaved).status(), 204);
  await expect(pinnedSection).toHaveCount(0);

  await board(fixture.hiddenBoard.name).click();
  await expect(title).toHaveText(fixture.hiddenBoard.name);
  await expect(board(fixture.hiddenBoard.name)).toHaveAttribute('aria-current', 'page');

  await projects.getByRole('link', { name: 'Overview', exact: true }).click();
  // The first visit to a page compiles it on the development server, which takes longer on a busy computer.
  await expect(page).toHaveURL(/\/project\?id=/, { timeout: 30_000 });
  await rail.getByRole('button', { name: 'Hide boards in ' + fixture.project.name }).click();
  await expect(board(fixture.hiddenBoard.name)).toHaveCount(0);
  await board(fixture.project.name).click();
  await expect(board(fixture.hiddenBoard.name)).toBeVisible();
  await expect(title).toHaveText(fixture.hiddenBoard.name);

  // Follow an uncached link directly, without running the source row’s click handler.
  await page.goto(base + '/project?id=' + fixture.project.id + '&openBoard=1', { waitUntil: 'networkidle' });
  await expect(title).toHaveText(fixture.hiddenBoard.name);
  await page.keyboard.press('n');
  await expect(quickAdd).toBeFocused();
  await page.keyboard.type('nn');
  await expect(quickAdd).toHaveValue('nn');
  await quickAdd.fill('');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  // A board picked in the sidebar leaves the combined view, and stays the only board.
  await page.goto(`${base}/board?id=${fixture.board.id}&boards=${fixture.board.id},${fixture.hiddenBoard.id}`, { waitUntil: 'networkidle' });
  await expect(title).toHaveText('2 boards merged');
  await board(fixture.hiddenBoard.name).click();
  await expect(title).toHaveText(fixture.hiddenBoard.name);
  await expect(page).not.toHaveURL(/boards=/);
  await expect(title).toHaveText(fixture.hiddenBoard.name);

  // Inbox belongs to no project: the sidebar keeps the last one.
  await rail.getByRole('link', { name: /^Inbox/ }).click();
  await expect(page).toHaveURL(/\/inbox/);
  await expect(board(fixture.board.name)).toBeVisible();
  // Whether Manage is open is remembered on this device, so only open it when it is folded.
  const manage = rail.getByRole('button', { name: 'Manage', exact: true });
  if (await manage.getAttribute('aria-expanded') === 'false') await manage.click();
  await rail.getByRole('link', { name: 'Trash', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/trash\\?project=${fixture.project.id}`));

  // The Search row opens the same palette as Cmd or Ctrl K, and gives focus back.
  const search = rail.getByRole('button', { name: 'Search', exact: true });
  const palette = page.getByRole('dialog', { name: 'Search Flowboard', exact: true });
  await search.click();
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('combobox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expect(search).toBeFocused();

  // A page opened before a deploy asks for a file that is gone: it loads again by itself, once.
  {
    const file = '**/_next/static/chunks/app/trash/page*.js*';
    let missing = 0;
    await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
    await page.route(file, route => { missing++; return missing === 1 ? route.fulfill({ status: 404, contentType: 'text/html', body: 'gone' }) : route.continue(); });
    await rail.getByRole('link', { name: 'Trash', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Trash', exact: true, level: 1 })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('This page stopped working')).toHaveCount(0);
    assert.ok(missing >= 1, 'the missing file was asked for');
    await page.unroute(file);
  }

  // Pages opened without a project in the address show the one the sidebar highlights, not the first in the list.
  {
    const session = '**/api/v1/session';
    await page.route(session, async route => {
      const response = await route.fetch();
      const body = await response.json();
      const [project] = body.data.accessibleProjects;
      body.data.accessibleProjects.unshift({ ...project, id: crypto.randomUUID(), name: 'Listed first' });
      await route.fulfill({ response, json: body });
    });
    // Activity shows the profile photo of the person who made the change.
    const photo = 'https://lh3.googleusercontent.com/a/synthetic';
    await page.route(photo, route => route.fulfill({ contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>' }));
    const activity = '**/api/v1/projects/' + fixture.project.id + '/activity*';
    await page.route(activity, async route => {
      const response = await route.fetch();
      const body = await response.json();
      for (const item of body.data) if (item.actor) item.actor.avatarUrl = photo;
      await route.fulfill({ response, json: body });
    });
    const highlighted = projects.getByRole('link', { name: fixture.project.name, exact: true });
    for (const [path, shown] of [
      ['/settings', () => expect(page.getByRole('textbox', { name: 'Project name' })).toHaveValue(fixture.project.name)],
      ['/people', () => expect(page.getByRole('combobox', { name: 'Select project' })).toContainText(fixture.project.name)],
      ['/trash', () => expect(page.getByRole('combobox', { name: 'Filter by project' })).toContainText(fixture.project.name)],
      ['/activity', () => expect(page.getByRole('combobox', { name: 'Activity project' })).toContainText(fixture.project.name)],
    ]) {
      await page.goto(base + path, { waitUntil: 'networkidle' });
      await shown();
      await expect(highlighted).toHaveAttribute('aria-current', 'true');
    }
    await expect(page.locator('.activity-event img.avatar-image').first()).toHaveAttribute('src', photo);
    // This dropdown sits inside its <label>: one click must choose and close it.
    await chooseValue(page.getByRole('combobox', { name: 'Activity scope' }), 'project');
    if (output) await page.screenshot({ path: output + '/activity-photos.png' });
    await page.unroute(session);
    await page.unroute(activity);
    await page.unroute(photo);
  }

  // One-letter keys can be turned off.
  await page.goto(`${base}/settings?tab=appearance`, { waitUntil: 'networkidle' });
  const keys = page.getByRole('switch', { name: /^One-letter shortcuts/ });
  if (await keys.getAttribute('aria-checked') === 'true') await keys.click();
  await expect(keys).toHaveAttribute('aria-checked', 'false');
  await page.goto(`${base}/board?id=${fixture.board.id}`, { waitUntil: 'networkidle' });
  await title.focus();
  await page.keyboard.press('n');
  await page.waitForTimeout(300);
  await expect(quickAdd).toHaveCount(0);
  await rail.getByRole('button', { name: 'New card', exact: true }).click();
  await expect(quickAdd).toBeFocused();
  await page.evaluate(() => localStorage.removeItem('flowboard-single-keys'));

  // Phone: the same sidebar as a drawer, closed with Escape, with no sideways scroll.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Show navigation', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Main navigation' })).toBeVisible();
  await rail.getByRole('button', { name: 'Hide boards in ' + fixture.project.name }).click();
  await expect(page.getByRole('dialog', { name: 'Main navigation' })).toBeVisible();
  await rail.getByRole('button', { name: 'Show boards in ' + fixture.project.name }).click();
  await expect(board(fixture.board.name)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Main navigation' })).toHaveCount(0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

  // Pin and unpin must both work by touch, even when the desktop rail was collapsed.
  await page.getByRole('button', { name: 'Show navigation', exact: true }).click();
  const phonePin = projects.getByRole('button', { name: 'Pin ' + fixture.board.name, exact: true });
  await expect(phonePin).toBeEnabled();
  assert.ok(await phonePin.evaluate(el => el.offsetWidth >= 44 && el.offsetHeight >= 44 && Number(getComputedStyle(el).opacity) > 0));
  await phonePin.click();
  await expect(pinnedLink).toBeVisible();
  await pinnedSection.getByRole('button', { name: 'Unpin ' + fixture.board.name + ' in ' + fixture.project.name, exact: true }).click();
  await expect(pinnedSection).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Long project names may wrap to two lines inside the phone drawer without sideways overflow.
  const longName = 'Quarterly Product Planning and Cross-Team Launch Coordination';
  const longSession = '**/api/v1/session';
  await page.route(longSession, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const target = body.data.accessibleProjects.find(p => p.id === fixture.project.id);
    if (target) target.name = longName;
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Show navigation', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Main navigation' })).toBeVisible();
  const longText = rail.getByRole('link', { name: longName, exact: true }).locator('.nav-text');
  const wrapMetrics = await longText.evaluate(el => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const lineHeight = parseFloat(style.lineHeight) || 17;
    return { whiteSpace: style.whiteSpace, clamp: style.webkitLineClamp, height: rect.height, lineHeight };
  });
  assert.notEqual(wrapMetrics.whiteSpace, 'nowrap');
  assert.equal(wrapMetrics.clamp, '2');
  assert.ok(wrapMetrics.height > wrapMetrics.lineHeight * 1.2 && wrapMetrics.height <= wrapMetrics.lineHeight * 2 + 6, JSON.stringify(wrapMetrics));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.keyboard.press('Escape');
  await page.unroute(longSession);
  await page.setViewportSize({ width: 1440, height: 1000 });
}

/** What each role sees in the sidebar of a project they were added to. */
export async function sidebarRole({ page, expect, fixture, base, role }) {
  const manages = role === 'owner' || role === 'manager';
  await page.goto(`${base}/board?id=${fixture.board.id}`, { waitUntil: 'networkidle' });
  const rail = page.locator('#rail');
  await expect(rail.getByRole('link', { name: fixture.board.name, exact: true })).toBeVisible();
  await expect(rail.getByRole('button', { name: 'Manage', exact: true })).toHaveCount(manages ? 1 : 0);
  await expect(rail.getByRole('button', { name: 'New board', exact: true })).toHaveCount(manages ? 1 : 0);
  await expect(rail.getByRole('button', { name: 'New card', exact: true })).toHaveCount(role === 'viewer' ? 0 : 1);
  await expect(rail.getByRole('link', { name: /^(People|Import|Settings|Trash)$/, includeHidden: true })).toHaveCount(manages ? 4 : 0);
  await rail.getByRole('region', { name: role === 'owner' ? 'Yours' : 'Shared with you' }).getByRole('link', { name: fixture.project.name }).waitFor();
  await page.getByRole('button', { name: 'Board options', exact: true }).click();
  for (const name of ['New board', 'Edit columns', 'Archive board', 'Invite people']) {
    await expect(page.getByRole('menuitem', { name, exact: true })).toHaveCount(manages ? 1 : 0);
  }
  await expect(page.getByRole('menuitem', { name: 'Project overview' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Only the owner was given the second board, apart from people who can see every board.
  if (!manages) await expect(rail.getByRole('link', { name: fixture.hiddenBoard.name, exact: true })).toHaveCount(0);
  await page.locator('#boardTitle').focus();
  await page.keyboard.press('n');
  await expect(page.getByRole('textbox', { name: /^New card title in / })).toHaveCount(role === 'viewer' ? 0 : 1);
}
