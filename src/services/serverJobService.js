import { checkServerTask, createTaskPackage, sha256 } from "./taskPackageService.js";
import { serverJobsTitle } from "./serverCapabilities.js";

const pending = new Map();
let submitting = false;

export async function serverRequest(path, { stationContext, ...options } = {}) {
  const target = new URL(path, "https://local.invalid");
  if (target.origin !== "https://local.invalid" || !/^\/api\/jobs(?:\/|$)/u.test(target.pathname)) {
    throw new Error("Неизвестный адрес службы заданий.");
  }
  const headers = new Headers(options.headers);
  headers.set("X-Clark-Request", "1");
  if (stationContext) headers.set("X-Clark-Context", stationContext);
  const response = await fetch(target.pathname + target.search, {
    ...options, headers, mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error",
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const reason = { 401: stationContext ? "Рабочее место не определено." : "Требуется вход в домен Windows.",
      403: "Нет доступа к заданиям сервера.",
      413: "Размер задания превышает ограничение сервера." }[response.status];
    const failure = new Error(detail?.message || reason || `Ошибка службы заданий (HTTP ${response.status}).`);
    failure.status = response.status;
    // Removing a seat from the classroom mapping also ends the current session.
    failure.contextChanged = (response.status === 409 && detail?.code === "context_changed")
      || (Boolean(stationContext) && [401, 403].includes(response.status) && detail?.code !== "monitor_denied");
    throw failure;
  }
  return response;
}

export async function listServerJobs({ limit = 100, offset = 0, signal, stationContext } = {}) {
  const query = new URLSearchParams({ limit, offset });
  const response = await serverRequest(`/api/jobs?${query}`, { signal, stationContext });
  const jobs = await response.json();
  if (!Array.isArray(jobs)) throw new Error("Сервер не вернул список заданий.");
  return jobs;
}

// Keep the administrator credential out of ordinary job requests, URLs and persisted state.
async function monitorRequest(path, { adminKey, stationContext, signal }, data) {
  if (!/^[0-9a-f]{64}$/iu.test(adminKey) || !stationContext) throw new Error("Проверьте ключ администратора.");
  const headers = { "X-Clark-Admin": adminKey };
  if (data) headers["Content-Type"] = "application/json";
  const response = await serverRequest("/api/jobs/monitor" + path, {
    method: data ? "POST" : "GET", headers, stationContext, signal,
    body: data ? JSON.stringify(data) : undefined, referrerPolicy: "same-origin",
  });
  return response.json();
}

export async function listMonitoredJobs({ offset = 0, limit = 50, ...options }) {
  return monitorRequest("?" + new URLSearchParams({ offset, limit }), options);
}

async function readMonitorOutput(source, { id, offset, ...options }) {
  if (!/^[0-9a-f]{32}$/u.test(id)) throw new Error("Неверный номер задания.");
  if (offset != null && (!Number.isSafeInteger(offset) || offset < 0)) throw new Error("Неверная позиция в журнале.");
  const query = offset == null ? "" : "?" + new URLSearchParams({ offset });
  return monitorRequest("/" + id + "/" + source + query, options);
}

export const readMonitorLog = options => readMonitorOutput("log", options);
export const readMonitorIterations = options => readMonitorOutput("iterations", options);

export async function deleteMonitoredJobs({ ids, ...options }) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(id => !/^[0-9a-f]{32}$/u.test(id)) ||
      new Set(ids).size !== ids.length) throw new Error("Проверьте выбор заданий.");
  return monitorRequest("/delete", options, { ids });
}

// Keep IDs for the entire unfinished group. A lost HTTP response may follow
// successful admission. The server enforces uniqueness per owner and clientId.
function pendingRequest(key) {
  if (pending.has(key)) return pending.get(key);
  let clientId;
  try { clientId = globalThis.sessionStorage?.getItem(key); } catch { /* Memory still covers in-tab retry. */ }
  if (!clientId) clientId = crypto.randomUUID();
  try { globalThis.sessionStorage?.setItem(key, clientId); } catch { /* Storage may be disabled. */ }
  const request = { clientId, confirmed: false };
  pending.set(key, request);
  return request;
}

async function sendTask(entry, calculation, stationContext, signal) {
  signal?.throwIfAborted();
  const { name, files, blobs } = await createTaskPackage(entry, calculation);
  const { calculationType } = calculation;
  const modelica = calculationType === "modelica";
  // Keep the existing retry key for ordinary jobs, including requests pending across an upgrade.
  const fingerprint = [entry.rootHandle.name, entry.taskPath, files];
  if (stationContext) fingerprint.push(stationContext);
  if (modelica) fingerprint.push(calculationType);
  const key = "clark.pending-upload." + await sha256(new Blob([JSON.stringify(fingerprint)]));
  signal?.throwIfAborted();
  const request = pendingRequest(key);
  if (request.confirmed) return key;
  const manifest = JSON.stringify({ clientId: request.clientId, name, calculationType, files });
  if (new TextEncoder().encode(manifest).length > 1024 * 1024) {
    throw new Error("Размер списка файлов превышает 1 МиБ.");
  }
  const body = new FormData();
  body.append("manifest", manifest);
  blobs.forEach((blob, index) => body.append("files", blob, `${index}.bin`));
  // A legacy server could ignore an unknown manifest field and run the direct solver.
  const endpoint = modelica ? "/api/jobs/modelica" : "/api/jobs";
  const result = await serverRequest(endpoint, { method: "POST", body, stationContext, signal });
  const job = await result.json();
  signal?.throwIfAborted();
  if (!job?.id || !job.status || (job.clientId && job.clientId !== request.clientId)
      || (job.calculationType ?? "solver") !== calculationType) {
    throw new Error("Сервер не подтвердил приём задания.");
  }
  request.confirmed = true;
  return key;
}

export async function submitServerJobs(entries, {
  calculationType = "solver", omAvailable = false, omModels = [], stationContext, monitor = false, signal,
} = {}) {
  if (submitting) throw new Error("Дождитесь завершения предыдущей отправки.");
  const selected = entries.filter(entry => entry.enabled);
  if (!selected.length) throw new Error("Включите хотя бы одно задание.");
  if (!["solver", "modelica"].includes(calculationType)) throw new Error("Неизвестный тип серверного расчёта.");
  if (calculationType === "modelica" && (omAvailable !== true || !Array.isArray(omModels) || !omModels.length)) {
    throw new Error("Сервер не подтвердил доступность OM клиента.");
  }
  const calculation = { calculationType, omModels };
  submitting = true;
  const confirmed = [];
  try {
    const errors = [];
    for (const entry of selected) {
      signal?.throwIfAborted();
      try { await checkServerTask(entry, calculation); }
      catch (error) { errors.push(`«${entry.displayPath ?? entry.taskPath}» — ${error.message}`); }
    }
    signal?.throwIfAborted();
    if (errors.length) throw new Error(`Задания не отправлены. ${errors.join("\n")}`);
    for (const entry of selected) {
      try {
        confirmed.push(await sendTask(entry, calculation, stationContext, signal));
      } catch (error) {
        signal?.throwIfAborted();
        if (error.contextChanged) throw error;
        const path = entry.displayPath ?? entry.taskPath;
        throw new Error(`Сервер подтвердил ${confirmed.length} из ${selected.length}. «${path}» — ${error.message} Повторите отправку списка.`, { cause: error });
      }
    }
    for (const key of confirmed) {
      pending.delete(key);
      try { globalThis.sessionStorage?.removeItem(key); } catch { /* Storage may be disabled. */ }
    }
    return `Сервер принял заданий — ${confirmed.length}. Состояние доступно в окне «${serverJobsTitle(stationContext, monitor)}».`;
  } finally {
    submitting = false;
  }
}
