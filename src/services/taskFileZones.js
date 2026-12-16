import { createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { readWorkspaceBinding } from "./taskLaunchService.js";
import { readTextFile } from "./taskListFile.js";

const key = path => path.normalize("NFC").toLowerCase();
const none = { blocked: false, unknown: false, message: "" };
const uncertain = { blocked: false, unknown: true,
  message: "Не удалось проверить метки Windows в input3XX. Обновите список заданий." };
const marked = { blocked: true, unknown: false,
  message: "На исходных данных в input3XX остались метки Windows. Сохраните задание для снятия меток." };
const previouslyMarked = { ...uncertain, blocked: true,
  message: "Ранее обнаружены метки Windows в input3XX. Повторная проверка не завершена. Обновите список заданий." };

// Catalog and queue can use different directory handles for the same workspace.
// Keep their state together, with a separate key for each Windows binding.
const workspaces = new Map();
function workspace(id) {
  if (!workspaces.has(id)) {
    const [report, setReport] = createSignal(null);
    workspaces.set(id, { report, setReport, revision: 0 });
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
  const state = workspace(id);
  ++state.revision;
  const name = key(path);
  state.setReport(previous => {
    const blocked = new Set(previous?.blocked), unknown = new Set(previous?.unknown);
    if (status === "blocked" || status === "clear") {
      if (status === "blocked") blocked.add(name);
      else blocked.delete(name);
      unknown.delete(name);
    } else unknown.add(name);
    // A reply is newer than the last full scan, even if a stale report is
    // reread on focus. Keep it until the file catches up or a new scan arrives.
    const updates = new Map(previous?.updates);
    updates.set(name, { blocked: blocked.has(name), unknown: unknown.has(name) });
    return { ...previous, blocked, unknown, updates };
  });
}

function validPaths(paths) {
  return Array.isArray(paths) && paths.every(p => typeof p === "string" && /^[^/\\]+\/[^/\\]+$/u.test(p));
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
  // Only an explicit refresh of the project calls the native checker.
  // Saving already checks the task as part of the existing saved-input request.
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
