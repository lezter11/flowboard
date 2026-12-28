import { chooseValue } from './select-menu.mjs';
export async function practiceFlow({ browser, api, expect, output }) {
  const base = 'http://127.0.0.1:44932';
  for (const theme of ['light', 'dark']) {
    const { people, pool, project } = await api.fixture();
    const context = await browser.newContext({ colorScheme: theme, reducedMotion: 'reduce' });
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await context.addCookies([{ name: 'flowboard_session', value: people.outsider.session.id,
        domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
      await context.addInitScript(value => localStorage.setItem('flowboard-ui-theme', value), theme);
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.name));
      await page.goto(base + '/projects', { waitUntil: 'networkidle', timeout: 60000 });
      await page.locator('[data-tour="account"]:visible').first().click();
      await page.getByRole('menuitem', { name: 'Start walkthrough' }).click();
      const panel = page.locator('[data-practice]');
      await expect(panel).toHaveAttribute('data-practice', 'project');
      await page.reload({ waitUntil: 'networkidle' });
      await expect(panel).toHaveAttribute('data-practice', 'project');
      for (const width of [1440, 1024, 390, 320, 421]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(panel).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: output + '/practice-' + theme + '-' + width + '.png' });
      }
      await panel.getByRole('button', { name: 'Create sample project', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(panel).toBeHidden();
      await dialog.getByLabel('Project name').fill('Picnic');
      await dialog.getByRole('button', { name: 'Create project', exact: true }).click();
      await expect(panel).toHaveAttribute('data-practice', 'board');
      await expect(page).toHaveURL(/\/project\?id=/);
      const sampleId = new URL(page.url()).searchParams.get('id');
      await page.locator('#projectContent [data-tour="create-board"]:visible').first().click();
      await dialog.getByLabel('Board name').fill('Picnic planning');
      await dialog.getByRole('button', { name: 'Create board', exact: true }).click();
      await expect(panel).toHaveAttribute('data-practice', 'columns');
      await expect(page.locator('#boardTitle')).toHaveText('Picnic planning');
      await page.getByRole('button', { name: 'Board options', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Edit columns' }).click();
      await dialog.getByLabel('New column name').fill('Check weather');
      await dialog.getByRole('button', { name: 'Add column', exact: true }).click();
      await dialog.getByRole('button', { name: 'Close edit columns dialog' }).click();
      // Every step below is done with real clicks, so the walkthrough has to notice each one itself.
      await page.setViewportSize({ width: 1440, height: 900 });
      const at = async step => {
        await expect(panel).toHaveAttribute('data-practice', step);
        await expect(panel).toBeVisible();
        await page.screenshot({ path: output + '/practice-' + theme + '-step-' + step + '.png' });
      };
      const skip = () => panel.getByRole('button', { name: 'Skip this step', exact: true }).click();
      const open = name => panel.getByRole('button', { name: 'Open ' + name, exact: true }).click();
      await at('card');
      await page.locator('#rail [data-tour="new-card"]').click();
      const title = page.getByRole('textbox', { name: /^New card title in / });
      await title.fill('Plan a picnic');
      await chooseValue(page.getByLabel(/^Priority/), 'high');
      await chooseValue(page.getByLabel('Assignees', { exact: true }), { index: 1 });
      await page.getByRole('button', { name: 'Add card', exact: true }).click();
      await at('due');
      await page.getByRole('button', { name: 'Plan a picnic', exact: true }).click();
      const drawer = page.getByRole('dialog');
      await drawer.getByRole('button', { name: 'Due date', exact: true }).click();
      await drawer.getByLabel('Type a date', { exact: true }).fill('2027-01-15');
      await drawer.getByRole('button', { name: 'Apply', exact: true }).click();
      await drawer.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(panel).toHaveAttribute('data-practice', 'move');
      await drawer.getByRole('button', { name: 'Close card details' }).click();
      await at('move');
      await page.getByRole('button', { name: 'Move card: Plan a picnic' }).click();
      await dialog.locator('label.radio-row').nth(1).click();
      await dialog.locator('.dialog-foot .btn.primary').click();
      await at('invite');
      await expect(panel).toContainText('real email');
      await skip();
      await at('connections');
      // This server has no connector address configured, so the copy button stays off: connecting is optional.
      await open('Integrations');
      await expect(page.getByRole('button', { name: 'Copy Flowboard URL' })).toBeDisabled();
      await skip();
      await at('import');
      const download = page.waitForEvent('download');
      await panel.locator('a[download]').click();
      await expect((await download).suggestedFilename()).toBe('Practice.xlsx');
      await open('Import');
      await page.locator('#importFile').setInputFiles('apps/web/public/Practice.xlsx');
      await page.getByRole('button', { name: 'Check file' }).click();
      await page.getByRole('button', { name: 'Review and confirm import' }).click();
      await dialog.getByRole('button', { name: 'Confirm import' }).click();
      await at('inbox');
      await open('Inbox');
      await at('tasks');
      await open('My work');
      await at('activity');
      await open('Activity');
      await at('search');
      await page.locator('#rail').getByRole('button', { name: 'Search', exact: true }).click();
      await page.getByRole('dialog', { name: 'Search Flowboard', exact: true }).getByRole('combobox').fill('picnic');
      await expect(page.getByRole('dialog', { name: 'Search Flowboard', exact: true }).getByRole('option').first()).toBeVisible();
      await page.waitForTimeout(1500);
      await page.keyboard.press('Escape');
      await at('calendar');
      if (await panel.getByRole('button', { name: 'Open board', exact: true }).count()) await open('board');
      await page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Calendar' }).click();
      await expect(panel).toHaveAttribute('data-practice', 'finish');
      await panel.getByRole('button', { name: 'Delete sample project', exact: true }).click();
      const remove = panel.getByRole('button', { name: 'Delete permanently', exact: true });
      await expect(remove).toBeDisabled();
      await panel.getByRole('textbox').fill('Picnic');
      await expect(remove).toBeEnabled();
      await remove.click();
      await expect(panel).toHaveCount(0);
      const remaining = await pool.query('SELECT id FROM projects WHERE id = ANY($1)', [[project.id, sampleId]]);
      expect(remaining.rows).toEqual([{ id: project.id }]);
      expect(pageErrors).toEqual([]);
    } finally { await context.close(); }
  }
}
