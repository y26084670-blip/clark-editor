import { createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { readWorkspaceBinding } from "./taskLaunchService.js";
import { readTextFile, writeTextFile } from "./taskListFile.js";

const key = path => path.normalize("NFC").toLowerCase();
const none = { blocked: false, unknown: false, message: "" };
const uncertain = { blocked: false, unknown: true,
  message: "Не удалось проверить метки Windows в input3XX. Обновите список заданий." };
const marked = { blocked: true, unknown: false,
  message: "На исходных данных в input3XX остались метки Windows. Сохраните задание или обновите список заданий с новой версией CLARK." };
const previouslyMarked = { ...uncertain, blocked: true,
  message: "Ранее обнаружены метки Windows в input3XX. Повторная проверка не завершена. Обновите список заданий." };

// Catalog and queue can use different directory handles for the same workspace.
// Keep their state together, with a separate key for each Windows binding.
const workspaces = new Map();
function workspace(id) {
  if (!workspaces.has(id)) {
    const [report, setReport] = createSignal(null);
    workspaces.set(id, { report, setReport, revision: 0, pending: new Set() });
  }
  return workspaces.get(id);
}

export function inputZoneFor(id, path) {
  if (!id || !path) return none;
  const report = workspace(id).report();
  if (!report) return uncertain;
  const name = key(path);
  const blocked = report.blocked.has(name);
  if (report.unknown.has(name) || ((!report.request || report.unavailable) && !report.updates.has(name))) {
    return blocked ? previouslyMarked : uncertain;
  }
  return blocked ? marked : none;
}

export function publishInputZone(id, path, status) {
  // A save that finishes during a long scan has its own, more specific result.
  for (const pending of workspace(id).pending) pending.delete(key(path));
  publishZones(id, [[key(path), status]]);
}

function publishZones(id, entries) {
  const state = workspace(id);
  ++state.revision;
  state.setReport(previous => {
    const blocked = new Set(previous?.blocked), unknown = new Set(previous?.unknown);
    // A reply is newer than the last full scan, even if a stale report is
    // reread on focus. Keep it until the file catches up or a new scan arrives.
    const updates = new Map(previous?.updates);
    for (const [name, status] of entries) {
      if (status === "blocked" || status === "clear") {
        if (status === "blocked") blocked.add(name);
        else blocked.delete(name);
        unknown.delete(name);
      } else unknown.add(name);
      updates.set(name, { blocked: blocked.has(name), unknown: unknown.has(name) });
    }
    return { ...previous, blocked, unknown, updates };
  });
}

function validPaths(paths) {
  return Array.isArray(paths) && paths.every(p => typeof p === "string" && /^[^/\\]+\/[^/\\]+$/u.test(p));
}

const directoryName = name => typeof name === "string" && name.trim() && name.length <= 255
  && !/[. ]$|[\\/:*?"<>|\u0000-\u001f]/u.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name);

export function supportsProjectInputs(root, marker) {
  return root && !root.cloud && marker?.bindingState === "bound" && marker.projectInputsVersion === 1
    && marker.inputZonesVersion === 1 && typeof marker.rootName === "string" && key(marker.rootName) === key(root.name);
}

async function waitForProjectResult(root, result, header, paths, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    let text;
    try { text = await readTextFile(root, result); }
    catch (error) {
      // The handler atomically replaces an initially empty result file.
      if (error?.name !== "NotReadableError") throw error;
    }
    if (text) {
      const reply = JSON.parse(text.replace(/^\uFEFF/u, ""));
      if (reply.schemaVersion !== 1 || reply.workspaceId !== header.workspaceId || reply.requestId !== header.requestId) {
        throw new Error("Ответ CLARK не относится к этой проверке.");
      }
      if (reply.state === "error") throw new Error(reply.message || "CLARK не смог проверить проект.");
      const validList = list => validPaths(list) && list.every(path => paths.has(key(path)));
      const count = value => Number.isSafeInteger(value) && value >= 0;
      if (reply.state !== "completed" || reply.projectName !== header.projectName
        || !validList(reply.inputBlocked) || !validList(reply.inputUnknown)
        || !count(reply.clearedCount) || !count(reply.errorCount)) throw new Error("Некорректный отчёт CLARK о проверке проекта.");
      return reply;
    }
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, 300));
  } while (true);
  throw new Error("Нет ответа CLARK. Проверьте привязку диска и разрешите браузеру открыть CLARK.");
}

// Only an explicit task-list refresh sends this one-use request. Neither the
// calculation queue nor an absolute path participates in the operation.
export async function clearProjectInputZones(root, marker, projectName, tasks, {
  openProtocol = uri => { window.location.href = uri; }, timeoutMs = 120000, isCurrent = () => true,
} = {}) {
  if (!supportsProjectInputs(root, marker) || !tasks.length) return null;
  if (!directoryName(projectName) || !tasks.every(directoryName) || new Set(tasks.map(key)).size !== tasks.length) {
    throw new Error("Проверьте имена проекта и заданий.");
  }
  const current = await readWorkspaceBinding(root);
  if (!supportsProjectInputs(root, current) || current.workspaceId !== marker.workspaceId) {
    throw new Error("Привязка каталога изменилась. Выберите его повторно.");
  }
  const workspaceId = current.workspaceId, requestId = crypto.randomUUID();
  const header = { schemaVersion: 1, workspaceId, requestId, projectName };
  const payload = JSON.stringify({ ...header, tasks });
  if (tasks.length > 10000 || new TextEncoder().encode(payload).length > 4 * 1024 * 1024) {
    throw new Error("Список заданий слишком велик для проверки через CLARK.");
  }
  const base = "clark.project-inputs-" + requestId, request = base + ".json", result = base + ".result.json";
  const paths = new Set(tasks.map(task => key(projectName + "/" + task)));
  const pending = new Set(paths);
  const state = workspace(workspaceId);
  state.pending.add(pending);
  try {
    await writeTextFile(root, request, payload);
    if (!isCurrent()) return null;
    openProtocol("clark://project-inputs?" + new URLSearchParams({ workspace: workspaceId, request: requestId }));
    const reply = await waitForProjectResult(root, result, header, paths, timeoutMs);
    const blocked = new Set(reply.inputBlocked.map(key)), unknown = new Set(reply.inputUnknown.map(key));
    publishZones(workspaceId, Array.from(pending, name => [name,
      blocked.has(name) ? "blocked" : unknown.has(name) ? "unknown" : "clear"]));
    return { taskCount: tasks.length, clearedCount: reply.clearedCount, errorCount: reply.errorCount,
      blockedCount: blocked.size, unknownCount: unknown.size, message: reply.message || "" };
  } catch (error) {
    publishZones(workspaceId, Array.from(pending, name => [name, "unknown"]));
    throw error;
  } finally {
    state.pending.delete(pending);
    for (const name of [request, result]) {
      try { await root.removeEntry(name); }
      catch (error) {
        if (error?.name !== "NotFoundError") console.warn("Не удалось удалить " + name, error);
      }
    }
  }
}

async function readReport(root, id, expectedRequest) {
  const state = workspace(id), revision = ++state.revision;
  let received = false;
  try {
    const text = await readTextFile(root, "clark.file-zones.json");
    const report = text && JSON.parse(text.replace(/^\uFEFF/u, ""));
    // The old 'blocked' array also includes DOCS, outputs and libraries.
    if (report?.version !== 1 || report.workspaceId !== id || !report.requestId
      || !validPaths(report.inputBlocked) || !validPaths(report.inputUnknown)) return false;
    if (expectedRequest && report.requestId !== expectedRequest) return false;
    if (revision !== state.revision) return false;
    const previous = state.report(), updates = new Map();
    const blocked = new Set(report.inputBlocked.map(key)), unknown = new Set(report.inputUnknown.map(key));
    for (const name of unknown) if (previous?.blocked.has(name)) blocked.add(name);
    if (!previous?.request || previous.request === report.requestId) {
      for (const [name, update] of previous?.updates ?? []) {
        if (blocked.has(name) === update.blocked && unknown.has(name) === update.unknown) continue;
        if (update.blocked) blocked.add(name);
        else blocked.delete(name);
        if (update.unknown) unknown.add(name);
        else unknown.delete(name);
        updates.set(name, update);
      }
    }
    state.setReport({ request: report.requestId, blocked, unknown, updates });
    received = true;
    return true;
  } catch {
    return false;
  } finally {
    // When polling a fresh scan the previous report is expected until the reply arrives.
    if (!received && !expectedRequest && revision === state.revision) unavailable(id);
  }
}

function unavailable(id) {
  const state = workspace(id);
  state.setReport(previous => previous && { ...previous, unavailable: true });
}

export async function readInputZones(root) {
  if (!root || root.cloud) return null;
  const binding = await readWorkspaceBinding(root);
  if (binding?.bindingState !== "bound" || binding.inputZonesVersion !== 1
    || key(binding.rootName) !== key(root.name)) return null;
  const id = binding.workspaceId;
  await readReport(root, id);
  return id;
}

export function useTaskFileZones(roots, binding) {
  const [ids, setIds] = createSignal(new Map());
  let revision = 0, checkRevision = 0;
  async function refresh() {
    const ticket = ++revision;
    const current = [...new Set(untrack(roots).filter(root => root && !root.cloud))];
    const pairs = await Promise.all(current.map(async root => {
      try { return [root, { id: await readInputZones(root) }]; }
      catch { return [root, { id: ids().get(root)?.id, failed: true }]; }
    }));
    if (ticket === revision) setIds(new Map(pairs));
  }

  createEffect(() => {
    roots();
    binding();
    void refresh();
  });
  onMount(() => {
    window.addEventListener("focus", refresh);
    onCleanup(() => window.removeEventListener("focus", refresh));
  });
  onCleanup(() => { ++revision; ++checkRevision; });

  const lookup = (root, path) => {
    const catalog = ids().get(root);
    const zone = inputZoneFor(catalog?.id, path);
    if (catalog?.failed) return zone.blocked ? previouslyMarked : uncertain;
    return zone;
  };
  lookup.refresh = refresh;
  // Older handlers support only the read-only catalog scan.
  lookup.check = async (root, marker) => {
    const ticket = ++checkRevision;
    if (!root || root.cloud || marker?.bindingState !== "bound" || marker.inputZonesVersion !== 1
      || key(marker.rootName) !== key(root.name)) return refresh();
    const id = marker.workspaceId, request = crypto.randomUUID();
    try {
      window.location.href = `clark://zones?${new URLSearchParams({ workspace: id, request })}`;
      const deadline = Date.now() + 60000;
      do {
        await new Promise(resolve => setTimeout(resolve, 750));
        if (ticket !== checkRevision || !roots().includes(root) || binding()?.workspaceId !== id) return;
        if (await readReport(root, id, request)) return;
      } while (Date.now() < deadline);
    } catch { /* The warning is displayed beside the task name. */ }
    if (ticket === checkRevision) unavailable(id);
  };
  return lookup;
}
