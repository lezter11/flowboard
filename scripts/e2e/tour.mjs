import assert from 'node:assert/strict';

// Only guide receipts may change while someone reads the walkthrough.
async function workSnapshot(pool) {
  const result = {};
  for (const table of ['projects', 'boards', 'columns', 'cards', 'comments', 'activity_log', 'project_memberships', 'board_grants', 'pinned_boards']) {
    result[table] = (await pool.query(`SELECT * FROM ${table} t ORDER BY to_jsonb(t)::text`)).rows;
  }
  return result;
}

export async function tourFlow({ browser, api, expect, observations }) {
  const { pool, people, board } = await api.fixture({ guidesSeen: false });
  await pool.query("UPDATE users SET created_at='2025-01-01' WHERE id=$1", [people.owner.user.id]);
  await pool.query("UPDATE users SET created_at='2026-12-27' WHERE id IN ($1,$2)", [people.outsider.user.id, people.viewer.user.id]);
  const before = await workSnapshot(pool);
  const base = 'http://127.0.0.1:44932';
  async function visit(role, path, width, expectedOutcome, run, actors = people) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: role === 'owner' ? 'no-preference' : 'reduce', colorScheme: role === 'owner' ? 'dark' : 'light' });
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await context.addCookies([{ name: 'flowboard_session', value: actors[role].session.id,
        domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
      await context.addInitScript(theme => localStorage.setItem('flowboard-ui-theme', theme),
        role === 'owner' ? 'dark' : 'light');
      const page = await context.newPage();
      const guide = page.locator('[data-guide]');
      const press = name => guide.getByRole('button', { name, exact: true }).click();
      if (role === 'outsider' && actors === people) {
        // Hold eligibility until a real draft exists, then verify the offer waits for discard.
        const release = Promise.withResolvers();
        await page.route('**/api/v1/me/guides', async route => {
          await release.promise;
          await route.continue();
        });
        await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        await page.setViewportSize({ width: 421, height: 844 });
        await page.getByRole('button', { name: 'Create your first project' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('Project name').fill('Keep this draft');
        for (const width of [421, 390]) {
          await page.setViewportSize({ width, height: 844 });
          const buttons = dialog.locator('.dialog-foot button');
          await expect(buttons).toHaveCount(3);
          for (const button of await buttons.all()) await expect(button).toBeInViewport({ ratio: 1 });
          await expect(guide).toHaveCount(0);
        }
        const loaded = page.waitForResponse(response => response.url().endsWith('/me/guides'));
        release.resolve();
        assert.ok((await loaded).ok());
        await page.waitForLoadState('networkidle');
        await expect(guide).toHaveCount(0);
        await dialog.getByRole('button', { name: 'Close and keep draft' }).click();
        await expect(dialog).toHaveCount(0);
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('take-tour', { detail: 'welcome' })));
        await expect(guide).toHaveCount(0);
        await expect(page.getByText('Save or discard your draft before starting the tour.')).toBeVisible();
        await page.getByRole('button', { name: 'Create your first project' }).click();
        await expect(dialog.getByLabel('Project name')).toHaveValue('Keep this draft');
        await dialog.getByRole('button', { name: 'Discard draft' }).click();
        await page.setViewportSize({ width, height: 844 });
      } else await page.goto(base + path, { waitUntil: 'networkidle', timeout: 60_000 });
      await expect(guide).toContainText('Want a quick look around?', { timeout: 15_000 });
      if (role === 'owner') {
        const search = page.locator('#searchInput');
        await search.click();
        await expect(search).toBeFocused();
      } else await page.locator('main').first().focus();
      await page.keyboard.press('Escape');
      await expect(guide).toBeVisible();
      await press('Start');
      await expect(guide).toBeFocused();
      await expect(page.locator('[data-guided]')).toBeInViewport();
      await expect(guide).toBeInViewport({ ratio: 1 });
      const guideId = role === 'owner' ? 'plan-and-link' : 'welcome';
      const checkReceipt = () => expect.poll(async () => {
        const { rows } = await pool.query('SELECT outcome FROM user_guides WHERE user_id=$1 AND guide_id=$2',
          [actors[role].user.id, guideId]);
        return rows[0]?.outcome;
      }).toBe(expectedOutcome);
      await run(page, guide, press, checkReceipt);
      await expect(guide).toHaveCount(0);
      await checkReceipt();
      await page.reload({ waitUntil: 'networkidle' });
      await expect(guide).toHaveCount(0);
    } finally {
      await context.close();
    }
  }

  // The outsider owns no projects. The tour should point out creation without submitting a form.
  await visit('outsider', '/projects', 390, 'skipped', async (page, guide, press, checkReceipt) => {
    await expect(guide).toContainText('Your first project');
    await press('Next');
    await expect(guide).toContainText('Search everywhere');
    // Removing the shared trigger should retire each unavailable instruction exactly once.
    await page.locator('[data-guided]').evaluate(node => node.style.setProperty('display', 'none', 'important'));
    await expect(guide).toHaveCount(0);
    await checkReceipt();
    await page.locator('[data-tour="navigation"]').evaluateAll(nodes => nodes.forEach(node => node.style.removeProperty('display')));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('take-tour', { detail: 'welcome' })));
    await expect(guide).toContainText('Your first project');
    await press('Skip tour');
    await expect(guide).toHaveCount(0);
    // A release tour about cards has nothing to point at yet, so it must say so.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('take-tour', { detail: 'card-workflow' })));
    await expect(page.getByText('Create a board first to see this tour.')).toBeVisible();
    await expect(guide).toHaveCount(0);
  });

  await visit('viewer', '/board?id=' + board.id, 390, 'completed', async (page, guide, press) => {
    await expect(guide).toContainText('Your boards');
    await expect(guide).toContainText('Board options');
    await page.locator('[data-guided]').click();
    const drawer = page.getByRole('dialog', { name: 'Main navigation' });
    await expect(drawer).toBeVisible();
    await expect(guide).toHaveCount(0);
    await drawer.getByRole('link', { name: board.name, exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await expect(guide).toContainText('Your boards');
    await page.setViewportSize({ width: 1440, height: 844 });
    await expect(page.locator('[data-guided][data-tour="boards"]')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('[data-guided][data-tour="navigation"]')).toBeVisible();
    await expect(guide).toContainText('Your boards');
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(guide).toContainText('Your boards');
    for (let i = 0; i < 7; i++) {
      await expect(guide).toBeInViewport({ ratio: 1 });
      await expect(guide).not.toContainText(/Add work|Move a card/);
      if (await guide.getByRole('button', { name: 'Finish' }).isVisible()) {
        await press('Finish');
        return;
      }
      await press('Next');
    }
    assert.fail('Viewer never reached Finish');
  });

  await visit('owner', '/board?id=' + board.id, 1440, 'skipped', async (page, guide, press) => {
    await expect(guide).toContainText('Plan by date');
    await press('Next');
    await press('Back');
    await expect(guide).toContainText('Plan by date');
    await press('Skip tour');
    const account = page.locator('[data-tour="account"]:visible').first();
    await account.click();
    await page.getByRole('menuitem', { name: 'Take the tour' }).click();
    await expect(guide).toContainText('Your boards');
    await expect(guide).toBeFocused();
    await page.keyboard.press('n');
    await page.keyboard.press('/');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await press('Next');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(guide).toContainText('Add work');
      const button = page.locator(width === 390
        ? '#addCardBtn[data-guided][data-tour="new-card"]'
        : '#rail [data-guided][data-tour="new-card"]');
      await expect(button).toBeVisible();
      if (width === 1440) {
        const control = page.locator('#rail [data-tour="new-card"]');
        await control.evaluate(node => node.style.translate = '0 -200vh');
        await expect(button).toHaveCount(0);
        await page.waitForTimeout(500);
        await expect(guide).toContainText('Add work');
        await expect(guide).toBeInViewport({ ratio: 1 });
        await control.evaluate(node => node.style.removeProperty('translate'));
        await expect(button).toBeVisible();
        await control.evaluate(node => node.style.visibility = 'hidden');
        await expect(guide).toBeHidden();
        await page.keyboard.press('Escape');
        await control.evaluate(node => node.style.removeProperty('visibility'));
        await expect(guide).toBeVisible();
        await expect(guide).toContainText('Add work');
      }
      await button.click();
      const title = page.locator('[data-tour-block] textarea');
      await expect(guide).toHaveCount(0);
      await title.click();
      await page.keyboard.type('a');
      await page.keyboard.press('Backspace');
      await expect(title).toHaveValue('');
      await expect(title).toBeFocused();
      await page.keyboard.type('hello');
      await expect(title).toHaveValue('hello');
      await title.fill('');
      await page.keyboard.press('Escape');
      await expect(title).toHaveCount(0);
      await expect(guide).toContainText('Add work');
      const receipt = await pool.query("SELECT outcome FROM user_guides WHERE user_id=$1 AND guide_id='welcome'", [people.owner.user.id]);
      assert.equal(receipt.rowCount, 0);
    }
    await page.setViewportSize({ width: 1440, height: 844 });
    await press('Back');
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);
    await expect(account).toBeFocused();
    const welcome = async () => (await pool.query("SELECT outcome FROM user_guides WHERE user_id=$1 AND guide_id='welcome'", [people.owner.user.id])).rows[0]?.outcome;
    await expect.poll(welcome).toBe('skipped');
    // A saved collapse must not hide the board step, even if folded again during the tour.
    const currentToggle = page.locator('#rail [data-current-project]');
    await currentToggle.click();
    await expect(currentToggle).toHaveAttribute('aria-expanded', 'false');
    // Forget that receipt, so the checks below prove what the second run saves by itself.
    await pool.query("DELETE FROM user_guides WHERE user_id=$1 AND guide_id='welcome'", [people.owner.user.id]);
    await account.click();
    await page.getByRole('menuitem', { name: 'Take the tour' }).click();
    await expect(guide).toContainText('Your boards');
    await expect(currentToggle).toHaveAttribute('aria-expanded', 'true');
    await currentToggle.press('Space');
    await expect(currentToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#rail [data-guided][data-tour="boards"]')).toHaveCount(1);
    async function exercise(target, surface) {
      const control = page.locator('[data-guided][data-tour="' + target + '"]');
      for (let i = 0; i < 8 && !await control.isVisible(); i++) await press('Next');
      await control.click();
      await expect(surface).toBeVisible();
      await expect(guide).toHaveCount(0);
      // A drawer takes focus one frame after it appears. Escape before that goes to the page.
      // The Filter panel leaves focus on its button, so there is nothing to wait for there.
      await expect.poll(() => surface.evaluate(node => !node.matches('[role="dialog"]') || node.contains(document.activeElement))).toBe(true);
      await page.keyboard.press('Escape');
      await expect(surface).toHaveCount(0);
      await expect(control).toBeVisible();
    }
    await press('Next');
    await press('Next');
    await expect(guide).toContainText('Inside a card');
    const field = page.locator('#searchInput');
    await field.click();
    await page.keyboard.type('zzz qqq');
    await expect(page.locator('[data-tour="card"]:visible')).toHaveCount(0);
    await page.keyboard.type('ABC');
    await expect(field).toHaveValue('zzz qqqABC');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    expect((await pool.query("SELECT 1 FROM user_guides WHERE user_id=$1 AND guide_id='welcome'", [people.owner.user.id])).rowCount).toBe(0);
    await field.fill('');
    await expect(page.locator('[data-tour="card"]:visible').first()).toBeVisible();
    await field.blur();
    await expect(guide).toContainText('Inside a card');
    await exercise('card', page.getByRole('dialog', { name: /^Card details/ }));
    for (let i = 0; i < 7 && !(await guide.getByText('Move a card', { exact: true }).isVisible()); i++) {
      await press('Next');
    }
    await expect(page.locator('[data-tour="move"][data-guided]')).toBeVisible();
    // Scrolling the highlighted card away must keep the step and must not pull the board back.
    const move = await page.locator('[data-tour="move"][data-guided]').elementHandle();
    await move.evaluate(node => { node.closest('.card').style.translate = '0 -200vh'; });
    await expect(page.locator('[data-tour="move"][data-guided]')).toHaveCount(0);
    await page.waitForTimeout(900);
    await expect(guide).toContainText('Move a card');
    await expect(guide).toBeInViewport({ ratio: 1 });
    await move.evaluate(node => node.closest('.card').style.removeProperty('translate'));
    await expect(page.locator('[data-tour="move"][data-guided]')).toBeVisible();
    await exercise('filter', page.locator('.filter-panel'));
    await press('Next');
    await press('Next');
    await page.locator('[data-guided][data-tour="inbox"]').click();
    await expect(page).toHaveURL(/\/inbox/);
    await expect(guide).toContainText('Your Inbox');
    await press('Skip tour');
    await expect.poll(async () => {
      const { rows } = await pool.query("SELECT outcome FROM user_guides WHERE user_id=$1 AND guide_id='welcome'", [people.owner.user.id]);
      return rows[0]?.outcome;
    }).toBe('skipped');
    await page.goto(base + '/settings?tab=releases', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /^Show me: Calendar/ }).click();
    await expect(guide).toContainText('Plan by date');
    await expect(page.locator('[data-tour="layout"][data-guided]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);
    // At 200% page zoom a 1440 x 844 window has half the CSS viewport in each direction.
    await page.setViewportSize({ width: 720, height: 422 });
    await page.goto(base + '/settings?tab=releases', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /^Show me: Calendar/ }).click();
    await expect(guide).toContainText('Plan by date');
    await expect(guide).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '/settings?tab=releases', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Show me: Board management' }).click();
    await expect(guide).toContainText('1 of 3');
    await page.locator('[data-guided][data-tour="navigation"]').click();
    await page.getByRole('dialog', { name: 'Main navigation' }).getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(page).toHaveURL(/\/project\?/);
    await expect(guide).toContainText('1 of 3');
    await press('Next');
    await expect(guide).toContainText('Your boards');
    await press('Next');
    await expect(guide).toContainText('Make another board');
    await expect(page.locator('[data-guided][data-tour="create-board"]')).toBeVisible();
    await press('Skip tour');
  });

  assert.deepEqual(await workSnapshot(pool), before);
  // Intentional writes belong to a fresh account after the unchanged-work assertion.
  const setup = await api.fixture({ guidesSeen: false });
  await pool.query("UPDATE users SET created_at='2026-12-27' WHERE id=$1", [setup.people.outsider.user.id]);
  await visit('outsider', '/projects', 1440, 'completed', async (page, guide, press) => {
    const dialog = page.getByRole('dialog');
    const project = page.locator('[data-guided][data-tour="create-project"]');
    await project.click();
    await expect(guide).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(project).toBeVisible();
    await press('Next');
    await expect(guide).toContainText('Search everywhere');
    const create = page.locator('[data-tour="create-project"]:visible').first();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(guide).toContainText('Search everywhere');
      await create.click({ trial: true, timeout: 3000 });
    }
    await create.click();
    await dialog.getByLabel('Project name').fill('Guided project');
    await dialog.getByRole('button', { name: 'Create project', exact: true }).click();
    await page.locator('[data-guided][data-tour="create-board"]').click();
    await expect(guide).toHaveCount(0);
    await expect(dialog.getByRole('heading', { name: 'New board in Guided project', exact: true })).toBeVisible();
    await dialog.getByLabel('Board name').fill('Guided board');
    await dialog.getByRole('button', { name: 'Create board', exact: true }).click();
    await expect(page.locator('#boardTitle')).toHaveText('Guided board');
    await expect(guide).toContainText('Your boards');
    for (let i = 0; i < 8; i++) {
      if (await guide.getByRole('button', { name: 'Finish' }).isVisible()) {
        await press('Finish');
        return;
      }
      await press('Next');
    }
    assert.fail('Setup never reached Finish');
  }, setup.people);
  await pool.query("UPDATE users SET created_at='2026-12-27' WHERE id IN ($1,$2)", [setup.people.member.user.id, setup.people.manager.user.id]);
  const home = '/board?id=' + setup.board.id;
  await visit('member', home, 1440, 'skipped', async (page, guide, press) => {
    for (let i = 0; i < 7 && !(await guide.getByText('Move a card', { exact: true }).isVisible()); i++) await press('Next');
    // Do exactly what the step says: drag straight across, where the tour card itself is sitting.
    const card = page.locator('.card:has([data-guided])');
    const title = await card.getByRole('heading').innerText();
    const from = await card.boundingBox();
    const tour = await guide.boundingBox();
    const next = await page.locator('.column').nth(1).boundingBox();
    const y = Math.max(from.y + from.height / 2, tour.y + 20);
    const x = Math.min(next.x + next.width / 2, tour.x + tour.width - 20);
    assert.ok(x > next.x && x > tour.x && x < tour.x + tour.width && y < tour.y + tour.height, 'the drop point must be under the tour card: ' + JSON.stringify({ x, y, from, tour, next }));
    await page.mouse.move(from.x + 60, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 90, from.y + from.height / 2, { steps: 4 });
    await page.mouse.move(x, y, { steps: 12 });
    await expect(guide).toHaveCSS('opacity', '0');
    await page.mouse.up();
    await expect(page.locator('.column').nth(1).getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(guide).toHaveCSS('opacity', '1');
    await expect(guide).toContainText('Move a card');
    await press('Skip tour');
  }, setup.people);
  await visit('manager', home, 1440, 'skipped', async (page, guide, press) => {
    await press('Skip tour');
    const manage = page.locator('#rail [aria-controls="navgroup-manage"]');
    if (await manage.getAttribute('aria-expanded') === 'false') await manage.click();
    await expect(page.locator('#rail [data-tour="trash"]')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('take-tour', { detail: 'collaboration' })));
    await expect(guide).toContainText('1 of 4');
    await press('Next');
    await page.locator('[data-guided][data-tour="activity"]').click();
    await expect(page).toHaveURL(/\/activity/);
    await expect(guide).toContainText('Catch up with the team');
    // Back leads to a step about cards, so it must take people to the board.
    await press('Back');
    await expect(page).toHaveURL(/\/board\?/);
    await expect(guide).toContainText('Follow the conversation');
    await press('Next');
    await press('Next');
    await page.locator('[data-guided][data-tour="import"]').click();
    await expect(page).toHaveURL(/\/import/);
    await expect(guide).toContainText('Bring work in from Excel');
    await page.keyboard.press('ControlOrMeta+k');
    await expect(guide).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(guide).toContainText('Bring work in from Excel');
    await press('Next');
    await expect(guide).toContainText('Recover a card');
    await press('Finish');
  }, setup.people);
  observations.results.push({ name: 'Welcome on empty account, viewer on phone, release, replay, focus and unchanged work', status: 'pass' });
}
