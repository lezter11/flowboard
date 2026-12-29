/** Copies text and throws if it could not. Some browsers block the clipboard permission but still allow the older copy command. */
export async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch { /* try the older way */ }
  const before = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.setAttribute('aria-hidden', 'true');
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  // Everything outside an open dialog is inert and cannot be selected.
  (before?.closest('dialog') ?? document.body).append(field);
  let copied = false;
  try {
    field.focus({ preventScroll: true });
    field.select();
    copied = document.execCommand('copy');
  } finally {
    field.remove();
    before?.focus({ preventScroll: true });
  }
  if (!copied) throw new Error('Copy was blocked.');
}
