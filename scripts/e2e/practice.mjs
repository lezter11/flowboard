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
      await dialog.getByRole('button', { name: 'Create project' }).click();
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
      await dialog.getByRole('button', { name: 'Add column' }).click();
      await dialog.getByRole('button', { name: 'Close edit columns dialog' }).click();
      await expect(panel).toHaveAttribute('data-practice', 'card');
      await panel.getByText('Skip this step').click();
      await expect(panel).toHaveAttribute('data-practice', 'invite');
      await expect(panel).toContainText('real email');
      await panel.getByText('Skip this step').click();
      await expect(panel).toHaveAttribute('data-practice', 'connections');
      await panel.getByText('Skip this step').click();
      await expect(panel).toHaveAttribute('data-practice', 'import');
      const download = page.waitForEvent('download');
      await panel.locator('a[download]').click();
      await expect((await download).suggestedFilename()).toBe('Practice.xlsx');
      await panel.getByText('Skip this step').click();
      for (const step of ['inbox', 'tasks', 'activity', 'search', 'calendar']) {
        await expect(panel).toHaveAttribute('data-practice', step);
        await panel.getByText('Skip this step').click();
      }
      await expect(panel).toHaveAttribute('data-practice', 'finish');
      await panel.getByText('Delete sample project').click();
      const remove = panel.getByText('Delete permanently');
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
