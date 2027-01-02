import assert from 'node:assert/strict';

const SHORTCUT = process.platform === 'darwin' ? 'Meta+k' : 'Control+k';

/** Quick search: opens by shortcut and by the sidebar's event, finds a card beyond the loaded page, and never covers unsaved work. */
export async function searchPaletteFlow({ page, expect, fixture }) {
  const box = page.getByRole('combobox', { name: 'Search boards, projects and cards', exact: true });
  const palette = page.getByRole('dialog', { name: 'Search Flowboard', exact: true });
  const searches = [];
  const record = (request) => { if (new URL(request.url()).pathname.endsWith('/cards/search')) searches.push(request.url()); };
  page.on('request', record);
  const title = page.getByRole('heading', { level: 1 });
  await title.focus();
  await page.keyboard.press(SHORTCUT);
  await expect(box).toBeFocused();
  for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); assert.equal(await palette.evaluate((element) => element.contains(document.activeElement)), true, 'Tab stays inside the palette'); }
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expect(title).toBeFocused();

  await page.evaluate(() => window.dispatchEvent(new Event('flowboard:open-search')));
  await box.pressSequentially('card 24', { delay: 30 });
  const match = palette.getByRole('option', { name: /Regression card 24/ });
  await expect(match).toBeVisible();
  await expect(match).toHaveAttribute('aria-selected', 'true');
  assert.equal(await box.getAttribute('aria-activedescendant'), await match.getAttribute('id'));
  assert.ok(searches.length <= 2, `typing is debounced, saw ${searches.length} searches`);
  await expect(palette.locator('.palette-note')).toContainText(`Searched card IDs, titles and descriptions on the boards you can open in ${fixture.project.name}.`);
  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog', { name: 'Card details: Regression card 24', exact: true });
  const cardTitle = card.getByRole('textbox', { name: 'Card title', exact: true });
  await expect(cardTitle).toHaveValue('Regression card 24');

  await cardTitle.fill('Regression card 24 edited');
  await page.keyboard.press(SHORTCUT);
  await expect(page.getByText('Save or close this card first, then search.')).toBeVisible();
  await expect(palette).toHaveCount(0);
  await card.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(cardTitle).toHaveValue('Regression card 24');
  await card.getByRole('button', { name: 'Close card details', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const { key } = (await fixture.pool.query("SELECT p.key_prefix||'-'||c.card_number AS key FROM cards c JOIN projects p ON p.id=c.project_id WHERE c.id=$1", [fixture.cards[22].id])).rows[0];
  await page.keyboard.press(SHORTCUT);
  await box.fill(key.toLowerCase());
  await expect(palette.getByRole('option', { name: /Regression card 23/ })).toBeVisible();
  await box.fill('zzz no such card');
  await expect(palette.getByText('Nothing found for “zzz no such card”.')).toBeVisible();
  // Add a card opens this board's own form, with the title ready to type.
  await box.fill('add a card');
  await palette.getByRole('option', { name: /^Add a card/ }).click();
  const form = page.getByRole('textbox', { name: /^New card title in / });
  await expect(palette).toHaveCount(0);
  await expect(form).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  page.off('request', record);
}
