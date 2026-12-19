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

// Имена разных дисков могут совпадать. Сравнение дескрипторов не читает содержимое.
async function mostRecentFirst(handle, previous) {
  if (!handle) return previous;
  const others = await Promise.all(previous.map(async item => {
    try { return await handle.isSameEntry(item) ? null : item; }
    catch { return item; }
  }));
  return [handle, ...others.filter(Boolean)].slice(0, MAX_RECENT_DISKS);
}

export async function readRecentProjectDisks(browser = globalThis) {
  // Общий ключ disk также содержит выбор Viewer и прежних версий Editor.
  const [last, record] = await Promise.all([
    readProjectDisk(browser),
    accessStore("readonly", store => store.get(RECENT_KEY), browser).catch(() => null),
  ]);
  const previous = record?.version === 1 && Array.isArray(record.handles)
    ? record.handles.filter(isDirectory) : [];
  return mostRecentFirst(last, previous);
}

export async function saveProjectDisk(handle, browser = globalThis) {
  const previous = await readRecentProjectDisks(browser).catch(() => null);
  const handles = previous && await mostRecentFirst(handle, previous);
  await accessStore("readwrite", store => {
    if (handles) store.put({ version: 1, handles }, RECENT_KEY);
    return store.put({ version: 1, handle }, KEY);
  }, browser);
  let channel;
  try {
    channel = new browser.BroadcastChannel(CHANNEL);
    channel.postMessage({ version: 1, type: "changed" });
  } catch { /* Сохранённый диск по-прежнему доступен при открытии/фокусе вкладки. */ }
  finally { channel?.close(); }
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

export function watchProjectDisk(onChange, browser = globalThis) {
  let channel;
  try {
    channel = new browser.BroadcastChannel(CHANNEL);
    channel.onmessage = event => {
      if (event.data?.version === 1 && event.data.type === "changed") onChange();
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
