import { sortTaskDirectories } from "./taskLastOpenedService.js";

// Этот контракт одинаков в Editor и Viewer; выбранные проекты сюда не входят.
const DATABASE = "clark.project-disk.v1", STORE = "access", KEY = "disk";
const CHANNEL = "clark.project-disk.v1";
const QUEUE_KEY = "taskQueue";
const RECENT_KEY = "editorRecentDisks";
const MAX_RECENT_DISKS = 26; // По числу букв дисков Windows.

export function isProjectCatalog(name) {
  return typeof name === "string" && /^clark\..+/i.test(name) && name.length <= 255
    && name.toLowerCase() !== "clark.app" && !/[\\/<>:"|?*\x00-\x1f]|[. ]$/.test(name);
}

export async function listProjectCatalogs(disk) {
  const catalogs = [];
  // Служебные каталоги только перечисляются: их содержимое не открывается.
  for await (const [name, handle] of disk.entries()) {
    if (handle.kind === "directory" && isProjectCatalog(name)) catalogs.push({ name, handle });
  }
  return sortTaskDirectories(catalogs);
}

function accessStore(mode, operation, browser) {
  return new Promise((resolve, reject) => {
    let database, transaction, settled = false, value;
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); database?.close();
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => {
      finish(new Error("Хранилище доступа к диску не отвечает."));
      try { transaction?.abort(); } catch { /* Транзакция уже завершена. */ }
    }, 5000);
    try {
      if (!browser.indexedDB) throw new Error("Хранилище доступа к диску недоступно.");
      const opening = browser.indexedDB.open(DATABASE, 1);
      opening.onupgradeneeded = () => {
        if (!opening.result.objectStoreNames.contains(STORE)) opening.result.createObjectStore(STORE);
      };
      opening.onerror = () => finish(opening.error);
      opening.onblocked = () => finish(new Error("Хранилище доступа к диску занято другой вкладкой."));
      opening.onsuccess = () => {
        database = opening.result;
        if (settled) { database.close(); return; }
        database.onversionchange = () => database.close();
        try {
          transaction = database.transaction(STORE, mode);
          transaction.oncomplete = () => finish();
          transaction.onabort = () => finish(transaction.error || new Error("Доступ к хранилищу диска прерван."));
          transaction.onerror = () => finish(transaction.error || new Error("Ошибка хранилища доступа к диску."));
          const request = operation(transaction.objectStore(STORE));
          request.onsuccess = () => { value = request.result; };
        } catch (error) { finish(error); }
      };
    } catch (error) { finish(error); }
  });
}

function isDirectory(handle) {
  return handle?.kind === "directory" && typeof handle.entries === "function";
}

export async function readProjectDisk(browser = globalThis) {
  const record = await accessStore("readonly", store => store.get(KEY), browser);
  return record?.version === 1 && isDirectory(record.handle) ? record.handle : null;
}

// В Windows разные корни могут иметь одно имя «\\». Номера относятся к
// дескрипторам, порядок кнопок меняется независимо от номеров.
export function diskLabel(item) {
  return item?.alias || (item ? `Диск ${item.number}` : "Диск с проектами");
}

export async function findProjectDisk(entries, handle) {
  if (!handle) return null;
  const matches = await Promise.all(entries.map(async entry => {
    try { return await handle.isSameEntry(entry.handle); }
    catch { return false; }
  }));
  return entries[matches.indexOf(true)] ?? null;
}

async function moveToFront(history, handle) {
  const match = await findProjectDisk(history.entries, handle);
  const item = match ? { ...match, handle } : { handle, number: history.nextNumber++, alias: "" };
  history.entries = [item, ...history.entries.filter(entry => entry !== match)].slice(0, MAX_RECENT_DISKS);
}

async function readHistory(browser) {
  const [last, record] = await Promise.all([
    readProjectDisk(browser),
    accessStore("readonly", store => store.get(RECENT_KEY), browser),
  ]);
  // В Editor 5.4.14 были только handles, в прежнем Viewer только disk.
  const handles = record?.version === 1 && Array.isArray(record.handles) ? record.handles : [];
  const entries = handles.map((handle, index) => {
    const meta = record.metadata?.[index];
    return { handle, number: meta?.number ?? handles.length - index, alias: meta?.alias ?? "" };
  }).filter(item => isDirectory(item.handle));
  const history = { entries, nextNumber: Math.max(record?.nextNumber || 1, ...entries.map(item => item.number + 1)) };
  if (last) await moveToFront(history, last);
  return history;
}

export async function readRecentProjectDisks(browser = globalThis) {
  return (await readHistory(browser)).entries;
}

// isSameEntry асинхронен и не удерживает транзакцию IndexedDB открытой.
// Сериализуем изменения из двух вкладок, а саму запись делаем атомарно.
function changeHistory(browser, handle, alias) {
  const select = alias === undefined;
  const update = async () => {
    const history = await readHistory(browser);
    if (select) {
      await moveToFront(history, handle);
    } else {
      const current = await findProjectDisk(history.entries, handle);
      if (!current) throw new Error("Диск отсутствует в списке. Выберите его заново.");
      const name = alias.trim();
      if (name.length > 40 || /^[\\/]+$/.test(name) || /[\x00-\x1f]/.test(name)) {
        throw new Error("Укажите подпись длиной до 40 символов, например D:.");
      }
      if (name && (/^диск\s+\d+$/iu.test(name) && name.toLowerCase() !== `диск ${current.number}`
        || history.entries.some(item => item !== current && diskLabel(item).toLowerCase() === name.toLowerCase()))) {
        throw new Error("Эта подпись уже используется или зарезервирована для номера диска.");
      }
      current.alias = name.toLowerCase() === `диск ${current.number}` ? "" : name;
    }
    const { entries, nextNumber } = history;
    await accessStore("readwrite", store => {
      if (select) store.put({ version: 1, handle }, KEY);
      return store.put({ version: 1, nextNumber, handles: entries.map(item => item.handle),
        metadata: entries.map(({ number, alias }) => ({ number, alias })) }, RECENT_KEY);
    }, browser);
    let channel;
    try {
      channel = new browser.BroadcastChannel(CHANNEL);
      channel.postMessage({ version: 1, type: select ? "changed" : "labels" });
    } catch { /* Выбор доступен при открытии или возврате в окно. */ }
    finally { channel?.close(); }
    return entries;
  };
  return browser.navigator?.locks?.request ? browser.navigator.locks.request(CHANNEL, update) : update();
}

export async function saveProjectDisk(handle, browser = globalThis) {
  return (await changeHistory(browser, handle))[0];
}

export function renameProjectDisk(handle, alias, browser = globalThis) {
  return changeHistory(browser, handle, alias);
}

export async function readTaskQueueCatalog(disk, browser = globalThis) {
  const record = await accessStore("readonly", store => store.get(QUEUE_KEY), browser);
  if (record?.version !== 1 || !isProjectCatalog(record.catalog)
    || record.disk?.kind !== "directory" || !await disk.isSameEntry(record.disk)) return null;
  return record.catalog;
}

export async function saveTaskQueueCatalog(disk, catalog, browser = globalThis) {
  if (disk?.kind !== "directory" || !isProjectCatalog(catalog)) throw new Error("Некорректный каталог списка заданий.");
  await accessStore("readwrite", store => store.put({ version: 1, disk, catalog }, QUEUE_KEY), browser);
}

export function watchProjectDisk(onChange, browser = globalThis, includeLabels = false) {
  let channel;
  try {
    channel = new browser.BroadcastChannel(CHANNEL);
    channel.onmessage = event => {
      if (event.data?.version === 1 && (event.data.type === "changed" || (includeLabels && event.data.type === "labels"))) onChange();
    };
  } catch { /* Уведомления необязательны; доступ сохраняется в IndexedDB. */ }
  return () => channel?.close();
}

export function projectDiskPermission(handle, { request = false } = {}) {
  // requestPermission вызывается непосредственно из пользовательского щелчка.
  const method = request ? "requestPermission" : "queryPermission";
  return typeof handle?.[method] === "function"
    ? handle[method]({ mode: "readwrite" }) : Promise.resolve("prompt");
}
