/** Locate options through the trigger so two open dialogs cannot share a choice. */
export async function openChoices(trigger) {
  if (await trigger.evaluate(node => node.tagName === 'SELECT')) return trigger.locator('option');
  // Hold the button itself: once open, its list carries the same label.
  const button = await trigger.elementHandle();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  const id = await button.getAttribute('aria-controls');
  return trigger.page().locator(`[id="${id}"] [role="option"]`);
}

export async function chooseValue(trigger, value) {
  if (await trigger.evaluate(node => node.tagName === 'SELECT')) {
    await trigger.selectOption(value);
    return;
  }
  const button = await trigger.elementHandle();
  const choices = await openChoices(trigger);
  const option = typeof value === 'string'
    ? choices.and(trigger.page().locator(`[data-value="${value}"]`))
    : choices.nth(value.index);
  await option.click();
  // One click chooses and closes. A list inside a <label> used to open again.
  await trigger.page().waitForFunction(node => !node.isConnected || node.getAttribute('aria-expanded') !== 'true', button);
}
