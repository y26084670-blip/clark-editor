import { DIRECTORIES, FILES } from "./schemas/common/constants.js";
import { publishInputZone } from "./taskFileZones.js";
import { readWorkspaceBinding } from "./taskLaunchService.js";
import { readTextFile, writeTextFile } from "./taskListFile.js";
import { SUMMARY_FILE_NAME } from "./taskSummaryService.js";

// The user may browse another catalog or change the queue after loading a task.
const taskCatalogs = new WeakMap();
const inputNames = new Set(Object.values(FILES));

export function rememberTaskCatalog(task, root) {
  if (root && !root.cloud && !task.cloud) taskCatalogs.set(task, root);
}

async function digest(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

// One local invocation per explicit save. The first reply releases the writer;
// the second checks only the exact bytes that reached writable.close().
export async function beginInputSave(task, schemas, model, {
  openProtocol = uri => { window.location.href = uri; },
  timeoutMs = 30000,
} = {}) {
  const root = taskCatalogs.get(task);
  if (!root || typeof root.resolve !== "function") return null;
  const binding = await readWorkspaceBinding(root);
  if (binding?.bindingState !== "bound" || binding.savedInputVersion !== 1) return null;
  const path = await root.resolve(task);
  if (root.name.toLowerCase() !== binding.rootName.toLowerCase() || path?.length !== 2
    || path.some(part => !part || part === "." || part === ".." || /[\\/:]/u.test(part))) {
    throw new Error("Проверьте привязку каталога загруженного задания к CLARK.");
  }

  const files = schemas.filter(({ id, config }) => model[id] != null
    && config.directory === DIRECTORIES.INPUT && inputNames.has(config.file))
    .map(schema => schema.config.file);
  if (!files.length) return null;
  files.push(SUMMARY_FILE_NAME);

  const workspaceId = binding.workspaceId, requestId = crypto.randomUUID();
  const header = { schemaVersion: 1, workspaceId, requestId };
  const taskPath = path.join("/");
  let inputZone = "unknown";
  const base = `clark.saved-input-${requestId}`;
  const request = base + ".json", result = base + ".result.json", written = base + ".written.json";
  const send = (file, payload) => writeTextFile(root, file, JSON.stringify({ ...header, ...payload }));
  async function cleanup() {
    for (const name of [request, written, result]) {
      try { await root.removeEntry(name); }
      catch (error) {
        if (error?.name !== "NotFoundError") console.warn("Не удалось удалить " + name, error);
      }
    }
  }

  async function waitFor(state) {
    const deadline = Date.now() + timeoutMs;
    do {
      // CLARK replaces the result atomically. Chromium can invalidate the
      // previous File between getFile() and text() during that replacement.
      let text;
      try { text = await readTextFile(root, result); }
      catch (error) {
        if (error?.name !== "NotReadableError") throw error;
      }
      if (text) {
        const response = JSON.parse(text.replace(/^\uFEFF/u, ""));
        if (response.schemaVersion !== 1 || response.workspaceId !== workspaceId
          || response.requestId !== requestId) throw new Error("Ответ CLARK не относится к этому сохранению.");
        // An error may still include a successful check of the actual files.
        // Never interpret successful writing alone as proof that the marks are gone.
        if (response.state === "error" || (state === "completed" && response.state === state)) {
          inputZone = response.inputZone;
        }
        if (response.state === state) return;
        if (response.state === "error") throw new Error(response.message || "Не удалось снять метки Windows.");
        if (!(state === "completed" && response.state === "ready")) {
          throw new Error("Неожиданный ответ CLARK при снятии меток Windows.");
        }
      }
      if (Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (true);
    throw new Error("Нет ответа CLARK. Проверьте привязку каталога и разрешите браузеру открыть CLARK.");
  }

  try {
    await send(request, { taskPath, files });
    openProtocol(`clark://saved-input?workspace=${workspaceId}&request=${requestId}`);
    await waitFor("ready");
  } catch (error) {
    publishInputZone(workspaceId, taskPath, inputZone);
    await cleanup();
    throw error;
  }

  const closed = new Map();
  return {
    record(name, text) {
      if (files.includes(name)) closed.set(name, text);
    },
    async finish() {
      try {
        const committed = [];
        for (const [name, text] of closed) committed.push({ name, sha256: await digest(text) });
        await send(written, { files: committed });
        await waitFor("completed");
      } finally {
        publishInputZone(workspaceId, taskPath, inputZone);
        await cleanup();
      }
    },
  };
}
