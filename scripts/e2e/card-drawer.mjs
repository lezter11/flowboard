import assert from 'node:assert/strict';
import { pickOption } from './card-controls.mjs';

/** The drawer opens with what the board knows, but nothing can be edited until the saved version has arrived. */
export async function cardDrawerFlow({ page, expect, fixture }) {
  const id = fixture.cards[0].id;
  const drawer = page.getByRole('dialog', { name: /^Card details/ });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const path = `**/api/v1/cards/${id}`;
  await page.route(path, async (route) => { await held; await route.continue(); });
  await page.getByRole('button', { name: 'Regression card 01', exact: true }).click();
  await expect(drawer).toHaveAccessibleName('Card details: Regression card 01');
  await expect(drawer.getByText('High', { exact: true })).toBeVisible();
  assert.equal(await drawer.locator('input, textarea, select, [role="combobox"]').count(), 0, 'no field exists before the saved card arrives');
  await expect(drawer.getByRole('button', { name: /^(Save changes|Saving…|Try again)$/ })).toHaveCount(0);
  release();
  await expect(drawer.getByRole('textbox', { name: 'Card title', exact: true })).toHaveValue('Regression card 01');
  await page.unroute(path);

  // Description reads as text; Edit opens it, Escape leaves the box but keeps the text, and the bar names what is unsaved.
  await expect(drawer.getByText('Synthetic full card description', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Edit description', exact: true }).click();
  const box = drawer.getByRole('textbox', { name: 'Description', exact: true });
  await expect(box).toBeFocused();
  await box.fill('Edited description https://example.invalid/brief.');
  await page.keyboard.press('Escape');
  await expect(drawer.getByRole('button', { name: 'Edit description', exact: true })).toBeFocused();
  await expect(drawer.getByRole('link', { name: 'https://example.invalid/brief', exact: true })).toHaveAttribute('rel', 'noopener noreferrer');
  await pickOption(drawer, 'Priority', 'Medium');
  await expect(drawer.getByText('Unsaved changes: priority and description')).toBeVisible();

  // Closing keeps the drafts, and says so without a warning colour.
  await drawer.getByRole('button', { name: 'Close card details', exact: true }).click();
  const prompt = page.getByRole('alertdialog', { name: 'Close this card?' });
  const keep = prompt.getByRole('button', { name: 'Close and keep drafts', exact: true });
  assert.equal(await keep.evaluate((element) => element.classList.contains('danger')), false);
  await keep.click();
  await expect(drawer).toHaveCount(0);
  await page.getByRole('button', { name: 'Regression card 01', exact: true }).click();
  await expect(drawer.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Edited description https://example.invalid/brief.');
  await drawer.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(drawer.getByText('Synthetic full card description', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('button', { name: /^(Save changes|Saving…|Try again)$/ })).toHaveCount(0);
  assert.equal(await drawer.evaluate((element) => element.contains(document.activeElement)), true, 'focus stays in the drawer when the save bar goes');
  await drawer.getByRole('button', { name: 'Close card details', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
