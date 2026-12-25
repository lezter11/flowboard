/** Status and Priority on a card are drawn dropdowns (components/ui/select-menu.tsx): open one, then pick by name. */
export async function pickOption(scope, label, option) {
  await scope.getByRole('combobox', { name: label, exact: true }).click();
  await scope.getByRole('option', { name: option, exact: true }).click();
}

export async function cardAction(scope, name) {
  await scope.getByRole('button', { name: 'More card actions', exact: true }).click();
  await scope.getByRole('menuitem', { name, exact: true }).click();
}
