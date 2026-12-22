import { createServer } from 'vite';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, hmr: false }, plugins: [{ name: 'task-access-fixture', configureServer(server) {
  server.middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith('/__task-access')) return next();
    res.setHeader('Content-Type', 'text/html');
    res.end(await server.transformIndexHtml(req.url, '<html><body><div id="root"></div><script type="module" src="/test/browser/taskAccess.fixture.jsx"></script></body></html>'));
  });
} }] });
await server.listen();
// Persistent profiles exercise F5 with IndexedDB directory handles as in normal Chromium sessions.
const profile = await mkdtemp(resolve(tmpdir(), 'clark-task-access-'));
const browser = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true,
  viewport: { width: 1440, height: 900 },
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
page.setDefaultTimeout(15000);
const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error(error); });
let checks = 0;
const check = (message, value) => { assert.ok(value, message); checks++; console.log('PASS', message); };
const access = page.locator('.task-access-dialog'), help = page.locator('.general-information-dialog');
const recent = access.locator('.task-access-disks button[data-disk-number]');
const button = name => access.getByRole('button', { name, exact: true });
const focused = name => button(name).evaluate(el => {
  const style = getComputedStyle(el);
  return el === document.activeElement && !el.disabled
    && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
});
const enter = async name => {
  check(`Enter targets «${name}»`, await focused(name));
  await page.keyboard.press('Enter');
};
const pick = async (label = 'Выбрать диск с проектами') => {
  if (label === 'Другой диск…') await button(label).click();
  else await enter(label);
  await page.waitForFunction(() => !document.querySelector('.task-access-actions button:last-child').disabled);
};
const reloadAccess = async () => {
  await page.evaluate(() => localStorage.setItem('e3d.generalInformation.openAtStartup', 'false'));
  await page.reload(); await page.waitForFunction(() => window.accessFixture?.ready);
  await access.waitFor({ state: 'visible' });
};
const nextBindingRequest = previousId => page.evaluate(async old => {
  for (let attempt = 0; attempt < 300; attempt++) {
    const item = await accessFixture.read('clark.catalogs-request.json').catch(() => null);
    if (item?.requestId && item.requestId !== old) return item;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('Нет нового запроса привязки. ' + document.querySelector('.task-access-notice').innerText);
}, previousId);
const bound = () => page.waitForFunction(() => document.querySelector('.task-access-bind--bound'));
try {
  // Windows can return the same root name for different physical drives. Keep real
  // OPFS handles so IndexedDB, isSameEntry and permission checks still run normally.
  await page.addInitScript(() => {
    const prototype = FileSystemHandle.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, 'name');
    Object.defineProperty(prototype, 'name', { ...original, get() {
      const name = original.get.call(this);
      return name === 'Диск Д' || name === 'Только проекты' ? '\\' : name;
    } });
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__task-access`);
  await page.waitForFunction(() => window.accessFixture?.ready);
  await page.waitForLoadState("networkidle");
  check('quick start precedes disk access on first load', await help.isVisible() && !await access.isVisible());
  const shortcuts = help.locator('a[href^="/api/"]');
  check('the public Editor explains how to reach the class site without linking to a local API',
    await shortcuts.count() === 0 && await help.getByText(/Откройте Editor с сервера класса/).isVisible());
  await help.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await access.waitFor({ state: 'visible' });
  check('only one modal and focus inside access panel', await page.locator('dialog[open]').count() === 1 && await access.evaluate(el => el.contains(document.activeElement)));
  check('first use explains the Windows picker without inventing disk entries',
    await access.locator('.task-access-recent').count() === 0
    && (await access.locator('.task-access-hint').innerText()).includes('Выбор папки')
    && await button('Продолжить').isDisabled());
  for (const mode of ['cancel', 'denied']) {
    await page.evaluate(value => accessFixture.mode(value), mode); await pick();
    check(`${mode} keeps the picker available for retry without granting access`,
      await button('Выбрать диск с проектами').isEnabled() && await button('Продолжить').isDisabled());
  }
  await page.evaluate(() => accessFixture.mode('disk'));
  await pick();
  await page.waitForFunction(() => document.querySelectorAll('#projectCatalog option:not([value=""]):not([value^="cloud:"])').length === 2);
  check('service directories, clark.app and files excluded', JSON.stringify(await page.locator('#projectCatalog option:not([value=""]):not([value^="cloud:"])').allTextContents()) === JSON.stringify(['clark.projects', 'CLARK.Tests']));
  check('picker requests entire selected disk read-write', await page.evaluate(() => accessFixture.calls.every(call => call.mode === 'readwrite')));
  check('completed selection disables picker and displays catalog count', await button('Выбрать диск с проектами').isDisabled()
    && (await access.locator('.task-access-location').innerText()).includes('Выбрано каталогов: 2'));
  check('local solver instructions distinguish this PC', await access.evaluate(el => {
    const text = [...el.querySelectorAll('strong,b')].map(node => node.textContent);
    return text.includes('локальных') && text.some(words => words.includes('на данном'));
  }));
  const picks = await page.evaluate(() => accessFixture.calls.length);
  await button('Выбрать диск с проектами').evaluate(el => el.click());
  check('disabled picker cannot open another selection', await page.evaluate(() => accessFixture.calls.length) === picks);
  await enter('Связать с Решателем на этом ПК');
  const request = await nextBindingRequest();
  check('single request covers both catalogs', request.catalogs.length === 2 && new Set(request.catalogs.map(x => x.workspaceId)).size === 2);
  check('preparation preserves existing child markers', await page.evaluate(async () => { try { await accessFixture.marker('clark.projects'); return false; } catch (e) { return e.name === 'NotFoundError'; } }));
  await page.evaluate(() => accessFixture.ack('bound', true));
  await page.waitForTimeout(1200);
  check('stale result keeps focus on binding', !await access.locator('.task-access-bind--bound').count() && await focused('Связать с Решателем на этом ПК'));
  await page.evaluate(() => accessFixture.ack()); await bound();
  check('full confirmation changes button label and color', await button('Связано с Решателем на этом ПК').evaluate(el => el.classList.contains('task-access-bind--bound') && getComputedStyle(el).backgroundColor === 'rgb(152, 229, 181)'));
  await enter('Продолжить');
  await access.waitFor({ state: 'hidden' });
  check('Enter returns to the catalog list', await page.locator('#projectCatalog').evaluate(el => el === document.activeElement));
  // Оставляем только диск, сохранённый по общему с Viewer формату до появления списка.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('clark.project-disk.v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('access', 'readwrite');
      tx.objectStore('access').delete('editorRecentDisks');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }));
  await reloadAccess();
  await button('Диск 1').waitFor();
  check('F5 restores a disk saved by an earlier release without opening the picker',
    await focused('Диск 1') && await button('Другой диск…').isEnabled()
    && await page.evaluate(() => accessFixture.calls.length === 0));
  await page.evaluate(() => {
    const request = FileSystemHandle.prototype.requestPermission;
    FileSystemHandle.prototype.requestPermission = function () {
      FileSystemHandle.prototype.requestPermission = request;
      return Promise.resolve('denied');
    };
  });
  await pick('Диск 1');
  check('refused access allows retry or a new selection',
    (await access.innerText()).includes('Доступ к диску не разрешён')
    && await button('Другой диск…').isEnabled() && await button('Продолжить').isDisabled());
  await pick('Диск 1');
  check('reopening a saved disk does not show the Windows picker', await page.evaluate(() => accessFixture.calls.length === 0));
  check('new disk selection after F5 resets confirmation', await button('Связать с Решателем на этом ПК').evaluate(el => !el.classList.contains('task-access-bind--bound')));
  await enter('Связать с Решателем на этом ПК');
  await nextBindingRequest(request.requestId);
  await page.evaluate(() => accessFixture.ack('error'));
  await page.waitForFunction(() => document.querySelector('.task-access-notice')?.textContent.includes('1 из 2'));
  check('partial error remains yellow and retry is enabled', await button('Связать с Решателем на этом ПК').isEnabled() && await button('Связать с Решателем на этом ПК').evaluate(el => getComputedStyle(el).backgroundColor === 'rgb(255, 223, 85)'));
  const partialRequest = await page.evaluate(() => accessFixture.read('clark.catalogs-request.json'));
  await enter('Связать с Решателем на этом ПК');
  await nextBindingRequest(partialRequest.requestId);
  await page.evaluate(() => accessFixture.ack()); await bound();
  await enter('Продолжить');
  await access.waitFor({ state: 'hidden' });
  await reloadAccess(); await page.evaluate(() => accessFixture.mode('withoutSolver')); await pick('Другой диск…');
  check('projects without an installed solver remain accessible without binding',
    await button('Связать с Решателем на этом ПК').isDisabled() && await focused('Продолжить')
    && (await access.innerText()).includes('Решатель на данном ПК не установлен'));
  await enter('Продолжить');
  check('no server and no local installation disable the task queue', await page.locator('.task-launch-open-button').isDisabled());
  await reloadAccess();
  await button('Диск 2').waitFor();
  check('different Windows roots with identical names have distinct numbers',
    (await recent.allTextContents()).join('|') === 'Диск 2|Диск 1');
  await pick('Диск 2');
  check('Enter reopens the second root without mixing it up with the solver disk',
    await focused('Продолжить') && await button('Связать с Решателем на этом ПК').isDisabled()
    && (await access.locator('.task-access-location').innerText()).includes('Выбрано каталогов: 1')
    && await page.evaluate(() => accessFixture.calls.length === 0));
  await enter('Продолжить');
  await reloadAccess(); await page.evaluate(() => accessFixture.mode('empty')); await pick('Другой диск…');
  check('empty disk clears local catalog and project lists',
    await page.locator('#projectCatalog option:not([value=""]):not([value^="cloud:"])').count() === 0
    && await page.locator('#listProject option').count() === 1);
  check('completed empty-disk selection also disables picker', await button('Выбрать диск с проектами').isDisabled());
  check('empty disk allows continuing without binding', await button('Продолжить').isEnabled()
    && await button('Связать с Решателем на этом ПК').isDisabled());
  const emptyHint = await access.innerText();
  check('empty disk explains how to save the first cloud example',
    ['Продолжить', '☁', 'Загрузить на локальный диск', 'Применить', 'clark.projects'].every(label => emptyHint.includes(label)));
  await enter('Продолжить');
  await access.waitFor({ state: 'hidden' });
  await reloadAccess();
  await button('Диск 3').waitFor();
  check('saved disks are unique and most recent first',
    (await recent.allTextContents()).join('|') === 'Диск 3|Диск 2|Диск 1');
  await page.evaluate(() => accessFixture.mode('cancel'));
  await pick('Другой диск…');
  check('cancelling another disk retains the list', await recent.count() === 3 && await button('Продолжить').isDisabled());
  await mkdir('/tmp/clark-disk-browser', { recursive: true });
  await page.screenshot({ path: '/tmp/clark-disk-browser/recent.png' });
  await button('Диск 1').click();
  await button('Связать с Решателем на этом ПК').waitFor();
  await page.waitForFunction(() => !document.querySelector('.task-access-bind').disabled);
  check('a previous disk is restored without a second picker call', await page.evaluate(() => accessFixture.calls.length === 1));
  check('clicking the saved solver disk visibly focuses binding', await focused('Связать с Решателем на этом ПК'));
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: width === 1100 ? 600 : 900 });
    check(`dialog fits ${width}px`, await access.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }));
    check(`wide dialog fits both labels and keeps footer buttons aligned at ${width}px`, await access.evaluate(el => {
      const buttons = [...el.querySelectorAll('.task-access-actions button')].map(button => button.getBoundingClientRect());
      const actions = [...el.querySelectorAll('.task-access-row > button')].map(button => button.getBoundingClientRect());
      return el.getBoundingClientRect().width === 600 && actions.every(rect => rect.width === 250)
        && Math.abs(actions[0].height - actions[1].height) < 1 && Math.abs(buttons[0].top - buttons[1].top) < 1;
    }));
    await page.screenshot({ path: `/tmp/clark-disk-browser/access-${width}.png` });
  }
  await button('Продолжить').click();
  check('bind button is absent from main panel', !await page.getByRole('button', { name: 'Связать с Решателем на этом ПК', exact: true }).isVisible());
  const taskFolder = page.getByRole('button', { name: 'Просмотр каталога задания', exact: true });
  const taskSelectionTab = page.locator('[data-tab-id="tasks"]');
  await page.locator('[data-tab-id="general"]').click();
  check('an editor tab without a loaded task has no folder to browse', await taskFolder.isDisabled());
  await taskSelectionTab.click();
  const taskLabel = page.locator('#listTask .task-status-label', { hasText: 'Задание' });
  await page.locator('#listProject').selectOption('Project');
  await taskLabel.dblclick();
  await page.waitForFunction(() => accessFixture.path()?.includes('clark.projects/Project/Задание'));
  await taskSelectionTab.click();
  await page.locator('#projectCatalog').selectOption('CLARK.Tests');
  await page.waitForFunction(() => [...document.querySelector('#listProject').options].some(o => o.value === 'Другой проект'));
  check('switching catalogs updates projects and preserves loaded task', await page.evaluate(() => accessFixture.path() === 'clark.projects/Project/Задание'));
  check('disk access has no icon in the main panel', await page.getByRole('button', { name: 'Доступ к проектам', exact: true }).count() === 0);
  await page.locator('#listProject').selectOption('Другой проект');
  await taskLabel.click();
  check('highlighting another task leaves the task folder disabled on the selection tab', await taskFolder.isDisabled());
  for (const tab of await page.locator('.tabs-header [data-tab-id]:not([data-tab-id="tasks"])').all()) {
    await tab.click();
    check(`task folder is available on ${await tab.getAttribute('data-tab-id')}`, await taskFolder.isEnabled());
  }
  await taskFolder.click();
  check('the picker opens the loaded task despite the different list selection', await page.evaluate(async () => {
    const { id, startIn } = accessFixture.browseCalls.at(-1);
    const root = await navigator.storage.getDirectory();
    return id === 'task-browse' && (await root.resolve(startIn)).join('/') === 'access-test/Диск Д/' + accessFixture.path();
  }));
  await taskSelectionTab.click();
  check('returning to the selection tab disables the task folder again', await taskFolder.isDisabled());
  const beforeBrowse = await page.evaluate(() => ({ catalog: document.querySelector('#projectCatalog').value, project: document.querySelector('#listProject').value, path: accessFixture.path(), calls: accessFixture.calls.length }));
  await page.getByRole('button', { name: 'Просмотр каталога с проектами', exact: true }).click();
  check('folder browses the selected catalog without changing selection or disk access', await page.evaluate(before => {
    const call = accessFixture.browseCalls.at(-1);
    return call.startIn.name === before.catalog && call.id === 'project-catalog-browse'
      && document.querySelector('#listProject').value === before.project && accessFixture.path() === before.path && accessFixture.calls.length === before.calls;
  }, beforeBrowse));
  await page.evaluate(async () => {
    let handle = await navigator.storage.getDirectory();
    for (const name of ['access-test', 'Диск Д', 'CLARK.Tests']) handle = await handle.getDirectoryHandle(name);
    await handle.getDirectoryHandle('Добавленный проект', { create: true });
  });
  await page.getByRole('button', { name: 'Обновить список проектов', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelector('#listProject').options].some(o => o.value === 'Добавленный проект'));
  check('project refresh preserves the existing selection and loaded model', await page.locator('#listProject').inputValue() === 'Другой проект' && await page.evaluate(() => accessFixture.path()) === beforeBrowse.path);
  await page.locator('#listProject').selectOption('Добавленный проект');
  await page.evaluate(async () => {
    let handle = await navigator.storage.getDirectory();
    for (const name of ['access-test', 'Диск Д', 'CLARK.Tests']) handle = await handle.getDirectoryHandle(name);
    await handle.removeEntry('Добавленный проект');
  });
  await page.getByRole('button', { name: 'Обновить список проектов', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#listProject').value === '');
  check('deleting the selected project clears its list selection, not the loaded model', await page.evaluate(() => accessFixture.path()) === beforeBrowse.path);
  for (const width of [1100, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    check(`catalog and project controls align at ${width}px`, await page.evaluate(() => {
      const a = document.querySelector('#projectCatalog'), b = document.querySelector('#listProject');
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      const ca = document.querySelector('label[for="projectCatalog"]'), cb = document.querySelector('label[for="listProject"]');
      const f = getComputedStyle(ca), g = getComputedStyle(cb);
      const folder = document.querySelector('.task-project-browse').getBoundingClientRect(), refresh = document.querySelector('.task-project-actions .task-status-refresh').getBoundingClientRect();
      return Math.abs(x.left - y.left) < 1 && Math.abs(x.width - y.width) < 1 && Math.abs(x.height - y.height) < 1
        && Math.abs(ca.getBoundingClientRect().left - cb.getBoundingClientRect().left) < 1 && f.font === g.font
        && folder.right < refresh.left && Math.abs(refresh.right - y.right) < 1;
    }));
  }
  check('task refresh tooltip matches the requested text', await page.locator('.task-list-heading .task-status-refresh').getAttribute('title') === 'Обновить список заданий');
  await page.screenshot({ path: '/tmp/clark-disk-browser/catalogs.png' });
  await page.evaluate(() => localStorage.setItem('e3d.generalInformation.openAtStartup', 'false'));
  await page.reload(); await page.waitForFunction(() => window.accessFixture?.ready);
  await access.waitFor({ state: 'visible' });
  check('F5 opens access panel again', !await help.isVisible() && await page.evaluate(() => accessFixture.calls.length === 0));
  await button('Диск 1').waitFor();
  check('reopening moves a disk to the front without renumbering or duplicating it',
    (await recent.allTextContents()).join('|') === 'Диск 1|Диск 3|Диск 2' && await focused('Диск 1'));

  // Binding remains available for import on the server, even with local runs disabled.
  let solverVersion = '2.01.01';
  await page.route('**/clark-deployment.json', route => route.fulfill({ json: { deployment: 'lan' } }));
  await page.route('**/api/capabilities', route => route.fulfill({ json: {
    deployment: 'lan', accessMode: 'workstation', isServerHost: true,
    solverInstalled: true, solverAvailable: true, solverVersion,
  } }));
  await reloadAccess();
  const serverStatus = access.locator('.task-access-server');
  await serverStatus.filter({ hasText: solverVersion }).waitFor();
  await button('Диск 1').waitFor();
  check('F5 on the server visibly focuses the most recently selected disk', await focused('Диск 1'));
  await button('Диск 1').click();
  await access.locator('.task-access-bind:enabled').waitFor();
  check('clicking the saved disk on the server visibly focuses the binding action',
    await focused('Связать с Решателем на этом ПК') && await page.evaluate(() => accessFixture.calls.length === 0));
  await page.keyboard.press('Tab');
  check('Tab can skip optional binding on the server', await focused('Продолжить'));
  solverVersion = '2.01.02';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await serverStatus.filter({ hasText: solverVersion }).waitFor();
  check('a capabilities refresh preserves manual keyboard focus', await focused('Продолжить'));
  await page.keyboard.press('Shift+Tab');
  const beforeBinding = await page.evaluate(() => accessFixture.read('clark.catalogs-request.json'));
  await enter('Связать с Решателем на этом ПК');
  await nextBindingRequest(beforeBinding.requestId);
  await page.evaluate(() => accessFixture.ack()); await bound();
  await enter('Продолжить');
  await access.waitFor({ state: 'hidden' });
  await page.unroute('**/api/capabilities');
  // Open the real list on the disk that has projects only. No clark.app, binding or native protocol.
  const station = { room: 'A101', name: 'PC02', lesson: 'L01', context: 'A'.repeat(64) };
  let client = null;
  const uploads = [];
  await page.route('**/api/capabilities', route => route.fulfill(client ? { json: client } : { status: 503 }));
  await page.route('**/api/jobs', async route => {
    const request = route.request();
    uploads.push({ method: request.method(), context: request.headers()['x-clark-context'],
      body: request.postDataBuffer()?.toString('utf8') });
    await route.fulfill({ json: { id: 'job-1', status: 'QUEUED' } });
  });
  await reloadAccess();
  await serverStatus.waitFor();
  await page.evaluate(() => accessFixture.createClientTask());
  await button('Диск 2').click();
  await button('Продолжить').click();
  await page.locator('#listProject').selectOption('Учебный проект');
  const openList = page.locator('.task-launch-open-button');
  const list = page.locator('.task-launch-window');
  const onServer = list.getByRole('checkbox', { name: 'расчёт на сервере', exact: true });
  const execute = list.locator('.task-launch-start');
  await page.locator('#listTask .task-status-label').first().waitFor();
  await openList.click({ timeout: 5000 });
  await page.locator('#listTask .task-status-label').first().dragTo(list.locator('.task-launch-list'));
  await list.locator('.task-launch-row').waitFor();
  await list.locator('.task-launch-notice').filter({ hasText: 'Служба серверных расчётов недоступна' }).waitFor();
  check('a client without a solver defaults to the queue even while the API is offline',
    await onServer.isChecked() && await onServer.isEnabled() && await execute.isDisabled() && uploads.length === 0);
  const refreshServer = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  client = { deployment: 'lan', accessMode: 'workstation', isServerHost: false, authorized: false,
    solverInstalled: true, solverAvailable: true, queueAvailable: true, serverCalculationEnabled: true, canSubmit: true };
  await refreshServer();
  await list.locator('.task-launch-notice').filter({ hasText: 'Рабочее место не определено' }).waitFor();
  check('an unidentified client cannot submit despite the default checkmark',
    await execute.isDisabled() && await onServer.isChecked() && uploads.length === 0);
  client = { ...client, authorized: true, station };
  await refreshServer();
  await list.locator('.floating-window-title').filter({ hasText: 'PC02' }).waitFor();
  // Focus also reloads the list from disk. Wait until it can be used again.
  await list.locator('.task-launch-start:enabled').waitFor();
  check('first identification enables explicit submission without sending anything',
    await onServer.isEnabled() && await onServer.isChecked() && uploads.length === 0);
  await execute.click();
  await list.getByText(/Сервер принял заданий — 1/).waitFor();
  check('an unbound client posts one solver task with its own station context', uploads.length === 1
    && uploads[0].method === 'POST' && uploads[0].context === station.context
    && uploads[0].body.includes('"calculationType":"solver"') && uploads[0].body.includes('Задание ПК')
    && uploads[0].body.includes('input3XX/general.txt') && uploads[0].body.includes('input3XX/conrab.txt'));
  client = { ...client, station: { ...station, lesson: 'L02', context: 'B'.repeat(64) } };
  await refreshServer();
  await list.getByRole('alert').filter({ hasText: 'занятие изменилось' }).waitFor();
  check('a later lesson change blocks submission from the previous list', await execute.isDisabled() && uploads.length === 1);
  await reloadAccess();
  await access.locator('.task-access-station').filter({ hasText: 'PC02' }).waitFor();
  await button('Диск 2').click();
  await button('Продолжить').click();
  await openList.click();
  await list.locator('.task-launch-row').filter({ hasText: 'Задание ПК' }).waitFor();
  await list.locator('.task-launch-start:enabled').waitFor();
  check('a ready workstation reopens its saved list with the server selected',
    await onServer.isChecked() && await list.getByRole('radio', { name: 'импорт' }).isDisabled() && uploads.length === 1);
  await onServer.uncheck();
  await list.locator('.task-launch-notice').filter({ hasText: 'отметьте' }).waitFor();
  await list.getByRole('button', { name: 'Закрыть окно', exact: true }).click();
  await openList.click();
  await list.locator('.task-launch-notice').filter({ hasText: 'отметьте' }).waitFor();
  check('reopening the list on the same disk keeps manual deselection',
    !await onServer.isChecked() && await execute.isDisabled() && uploads.length === 1);
  await onServer.check();
  check('reselecting the queue enables Execute without automatically posting another task',
    await execute.isEnabled() && uploads.length === 1);
  // Quick Start uses the same live capabilities as the task list, including while the dialog is open.
  await page.evaluate(() => localStorage.setItem('e3d.generalInformation.openAtStartup', 'true'));
  client = { ...client, registrationState: 'unregistered', authorized: false, station: null };
  await page.reload();
  await help.waitFor();
  const expectShortcut = async (label, path) => {
    const link = help.getByRole('link', { name: label, exact: true });
    await link.waitFor();
    check('Quick Start offers only ' + label, await shortcuts.count() === 1
      && await link.evaluate(a => a.href === location.origin + a.getAttribute('href')
        && a.target === '_blank' && a.relList.contains('noopener') && a.relList.contains('noreferrer'))
      && await link.getAttribute('href') === path);
  };
  await expectShortcut('Зарегистрировать рабочее место', '/api/registration');
  client.registrationState = 'pending';
  await refreshServer();
  await expectShortcut('Проверить заявку', '/api/registration');
  client = { ...client, registrationState: 'registered', authorized: true, station, adminPanelAvailable: true };
  await refreshServer();
  await expectShortcut('Проверить регистрацию', '/api/registration');
  check('the registered profile sees the current seat and lesson', (await help.innerText()).includes('A101 · PC02 · Занятие L01'));
  client = { ...client, isServerHost: true, registrationState: 'server', adminPanelAvailable: undefined };
  await refreshServer();
  await expectShortcut('Управление рабочими местами', '/api/registration/admin');
  client.adminPanelAvailable = true;
  await refreshServer();
  await expectShortcut('Монитор серверных расчётов', '/api/monitor');
  const notice = await shortcuts.locator('..').innerText();
  check('the monitor shortcut describes all sections and a single key selection',
    ['листинг Решателя', 'управление рабочими местами', 'состояние сервера', 'один раз'].every(text => notice.includes(text)));
  client = null;
  await refreshServer();
  await shortcuts.waitFor({ state: 'detached' });
  check('a lost API removes the admin shortcut but leaves the wizard', await help.getByRole('link',
    { name: 'Открыть мастер установки сервера' }).isVisible());
  await page.unroute('**/api/jobs');
  await page.unroute('**/api/capabilities');
  await page.unroute('**/clark-deployment.json');

  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', {
    get() { throw new DOMException('Storage disabled', 'SecurityError'); },
  }));
  await reloadAccess();
  await pick();
  check('unavailable storage still allows choosing a disk and continuing',
    await button('Продолжить').isEnabled() && (await access.innerText()).includes('Не удалось запомнить выбор'));
  check('no browser exceptions', errors.length === 0);
  console.log(`${checks} browser checks passed`);
} finally { await browser.close(); await server.close(); await rm(profile, { recursive: true, force: true }); }
