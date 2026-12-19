export async function chooseProjectDisk(page) {
  const dialog = page.locator('.task-access-dialog');
  if (!(await dialog.isVisible())) { await page.reload(); await dialog.waitFor({ state: 'visible' }); }
  await dialog.getByRole('button', { name: /^(Выбрать диск с проектами|Другой диск…)$/ }).click();
  await dialog.getByRole('button', { name: 'Продолжить', exact: true }).click();
}
