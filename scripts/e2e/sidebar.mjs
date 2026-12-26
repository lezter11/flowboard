import assert from 'node:assert/strict';

/** Sidebar: boards under the project, New card and its N key, the last project kept on Inbox, and Manage only for people who manage that project. */
export async function sidebarFlow({ page, expect, fixture, base }) {
  const rail = page.locator('#rail');
  const title = page.locator('#boardTitle');
  const quickAdd = page.getByRole('textbox', { name: /^New card title in / });
  const board = (name) => rail.getByRole('link', { name, exact: true });
  await page.goto(`${base}/board?id=${fixture.board.id}`, { waitUntil: 'networkidle' });
  const projects = rail.getByRole('region', { name: 'Projects', exact: true });
  await expect(projects.getByRole('link', { name: fixture.project.name, exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(projects.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/projects?new=1');
  await expect(projects.getByRole('link', { name: 'All projects' })).toHaveAttribute('href', '/projects');
  const options = page.getByRole('button', { name: 'Board options', exact: true });
  await expect(options).toBeVisible();
  await options.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Edit columns' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options).toBeFocused();
  await expect(board(fixture.board.name)).toHaveAttribute('aria-current', 'page');
  await board(fixture.hiddenBoard.name).click();
  await expect(title).toHaveText(fixture.hiddenBoard.name);
  await expect(board(fixture.hiddenBoard.name)).toHaveAttribute('aria-current', 'page');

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

  // One-letter keys can be turned off.
  await page.goto(`${base}/settings?tab=appearance`, { waitUntil: 'networkidle' });
  const keys = page.getByRole('checkbox', { name: /^One-letter shortcuts/ });
  await keys.uncheck();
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
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Main navigation' })).toHaveCount(0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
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
  // Only the owner was given the second board, apart from people who can see every board.
  if (!manages) await expect(rail.getByRole('link', { name: fixture.hiddenBoard.name, exact: true })).toHaveCount(0);
  await page.locator('#boardTitle').focus();
  await page.keyboard.press('n');
  await expect(page.getByRole('textbox', { name: /^New card title in / })).toHaveCount(role === 'viewer' ? 0 : 1);
}
