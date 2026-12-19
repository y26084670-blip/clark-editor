import { inspectLocalSolver } from "./solverAvailability.js";
import { getFileSystemAccessSupport } from "./fileSystemAccessSupport.js";
import { isProjectCatalog, listProjectCatalogs, projectDiskPermission } from "./projectDiskAccessService.js";
export { isProjectCatalog, listProjectCatalogs } from "./projectDiskAccessService.js";

export const CATALOG_REQUEST_FILE = "clark.catalogs-request.json";
export const CATALOG_RESULT_FILE = "clark.catalogs-result.json";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validGuid = value => typeof value === "string" && GUID.test(value) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value);

export async function pickProjectDisk(browser = window, saved = null) {
  const support = getFileSystemAccessSupport(browser);
  if (!support.supported) throw new Error(support.message);
  // Запрашиваем доступ только по нажатию. При действующем разрешении запроса в браузере не будет.
  if (saved && await projectDiskPermission(saved, { request: true }) !== "granted") {
    throw new DOMException("Нет доступа к выбранному диску.", "NotAllowedError");
  }
  const handle = saved ?? await browser.showDirectoryPicker({ id: "clark-project-disk", mode: "readwrite" });
  const [catalogs, localSolver] = await Promise.all([listProjectCatalogs(handle), inspectLocalSolver(handle)]);
  return { handle, catalogs, localSolver };
}

export async function prepareCatalogBinding(disk, catalogs, label = disk.name) {
  if (!catalogs.length || catalogs.length > 1000) throw new Error("Для связывания выберите диск с каталогами clark.* (не более 1000).");
  const names = new Set();
  for (const { name } of catalogs) {
    if (!isProjectCatalog(name) || names.has(name.toLowerCase())) throw new Error("Некорректный список каталогов clark.*.");
    names.add(name.toLowerCase());
  }
  const request = { schemaVersion: 1, requestId: crypto.randomUUID(), requireLocalApp: true,
    catalogs: catalogs.map(({ name }) => ({ name, workspaceId: crypto.randomUUID() })) };
  const file = await disk.getFileHandle(CATALOG_REQUEST_FILE, { create: true });
  const stream = await file.createWritable();
  try { await stream.write(JSON.stringify(request, null, 2) + "\n"); await stream.close(); }
  catch (error) { try { await stream.abort(); } catch { /* Поток уже закрыт. */ } throw error; }
  const displayName = label && !/^[\\/]+$/.test(label) ? label : "Диск с проектами";
  return { ...request, uri: `clark://bind-catalogs?request=${request.requestId}&name=${encodeURIComponent(displayName)}` };
}

export async function readCatalogBindingResult(disk, request) {
  let file;
  try { file = await (await disk.getFileHandle(CATALOG_RESULT_FILE)).getFile(); }
  catch (error) { if (error?.name === "NotFoundError") return null; throw error; }
  if (file.size > 1024 * 1024) throw new Error("Слишком большой ответ Решателя.");
  const result = JSON.parse(await file.text());
  if (result.requestId !== request.requestId) return null;
  if (result.schemaVersion !== 1 || !["bound", "error"].includes(result.state) || !Array.isArray(result.catalogs)) {
    throw new Error("Некорректный ответ Решателя при связывании каталогов.");
  }
  const seen = new Set();
  for (const item of result.catalogs) {
    if (!validGuid(item.workspaceId) || seen.has(item.name)
      || !request.catalogs.some(expected => expected.name === item.name && expected.workspaceId === item.workspaceId)) {
      throw new Error("Ответ Решателя не соответствует выбранным каталогам.");
    }
    seen.add(item.name);
  }
  if (result.state === "bound" && seen.size !== request.catalogs.length) throw new Error("Решатель подтвердил не все каталоги.");
  return result;
}
