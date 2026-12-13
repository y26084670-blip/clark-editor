export const TASK_PLANAR_MODE_FILE = "_2d.e3d";

// Only the local summary header needs reading. No writes or permission prompts.
export const EMPTY_TASK_STATUS = Object.freeze({
  hasSolution: null, missingInput: null, hasGifs: null, hasComparison: null, omState: null, planar2D: null,
  errors: Object.freeze({}),
});

function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException("Проверка отменена", "AbortError");
}

export function unavailableTaskStatus(error) {
  const message = error?.message || "Не удалось проверить каталог задания";
  return { ...EMPTY_TASK_STATUS, errors: Object.fromEntries(
    ["hasSolution", "missingInput", "hasGifs", "hasComparison", "omState", "planar2D"].map(key => [key, message]),
  ) };
}

async function probe(parent, name, kind, signal) {
  checkAbort(signal);
  try {
    const handle = kind === "file"
      ? await parent.getFileHandle(name, { create: false })
      : await parent.getDirectoryHandle(name, { create: false });
    checkAbort(signal);
    return { exists: true, handle };
  } catch (error) {
    checkAbort(signal);
    if (error?.name === "AbortError") throw error;
    if (error?.name === "NotFoundError" || error?.name === "TypeMismatchError") return { exists: false };
    return { exists: null, error: error?.message || "Не удалось проверить наличие" };
  }
}

// Cloud examples use the published legacy index. Opening a cloud file here
// would download the entire report for every task in the list.
async function readSolution(output, signal) {
  const marker = output.exists === true ? await probe(output.handle, "_summary_out.txt", "file", signal) : output;
  if (!marker.exists || marker.handle.cloud) {
    return { fields: { hasSolution: marker.exists }, error: marker.error };
  }
  try {
    const file = await marker.handle.getFile();
    checkAbort(signal);
    const header = (await file.slice(0, 4096).text()).replace(/^\uFEFF/, "");
    checkAbort(signal);
    if (!header.trim()) throw new Error("Пустая сводка расчёта");
    // A planar calculation may have a 2D banner before the status.
    const lines = header.split(/\r?\n/, 12).map(line => line.trim());
    const statusLine = lines.find(line => /^STATUS\b/i.test(line));
    if (!statusLine) return { fields: { hasSolution: true } };
    const runStatus = /^STATUS\s*=\s*(COMPLETED|FAILED|TERMINATED)$/i.exec(statusLine)?.[1].toUpperCase();
    if (!runStatus) throw new Error("Неизвестный статус в сводке расчёта");
    const reason = lines.find(line => /^(?:REASON|MESSAGE|Причина)\s*[:=]/i.test(line));
    const runReason = reason?.replace(/^[^:=]+[:=]\s*/, "") ?? "";
    return { fields: { hasSolution: runStatus === "COMPLETED", runStatus, runReason } };
  } catch (error) {
    checkAbort(signal);
    if (error?.name === "AbortError") throw error;
    return { fields: { hasSolution: null }, error: error?.message || "Не удалось прочитать сводку расчёта" };
  }
}

export async function readTaskPlanarMode(taskHandle, { signal } = {}) {
  const input = await probe(taskHandle, "input3XX", "directory", signal);
  return input.exists === true ? probe(input.handle, TASK_PLANAR_MODE_FILE, "file", signal) : input;
}

export async function readTaskStatus(taskHandle, { signal } = {}) {
  const [input, output, comparison] = await Promise.all([
    probe(taskHandle, "input3XX", "directory", signal),
    probe(taskHandle, "output3XX", "directory", signal),
    // Same task-root directory as Viewer taskTestProtocolService.
    probe(taskHandle, "comparison", "directory", signal),
  ]);
  const [summary, demo] = await Promise.all([
    readSolution(output, signal),
    output.exists === true ? probe(output.handle, "demo", "directory", signal) : output,
  ]);
  const [activeOM, disabledOM, planar] = input.exists === true ? await Promise.all([
    probe(input.handle, "om-client.json", "file", signal),
    probe(input.handle, "_om-client.json", "file", signal),
    probe(input.handle, TASK_PLANAR_MODE_FILE, "file", signal),
  ]) : [input, input, input];
  const omState = activeOM.exists === true ? "active" : activeOM.exists === null ? null
    : disabledOM.exists === true ? "disabled" : disabledOM.exists === null ? null : "none";
  checkAbort(signal);
  const errors = {};
  const omError = activeOM.error || disabledOM.error;
  if (omError) errors.omState = omError;
  if (activeOM.exists === true && disabledOM.exists === true) {
    errors.omState = "Одновременно найдены om-client.json и _om-client.json. Активный селектор существует; устраните конфликт файлов.";
  }
  for (const [key, result] of [["missingInput", input], ["hasSolution", summary],
    ["hasGifs", demo], ["hasComparison", comparison], ["planar2D", planar]]) {
    if (result.error) errors[key] = result.error;
  }
  return {
    omState,
    planar2D: planar.exists,
    ...summary.fields,
    missingInput: input.exists === null ? null : !input.exists,
    hasGifs: demo.exists,
    hasComparison: comparison.exists,
    errors,
  };
}

async function resolveTaskStatusDirectory(entry, signal) {
  if (entry.handle) return { exists: true, handle: entry.handle };
  const parts = String(entry.path ?? "").replaceAll("\\", "/").split("/");
  if (!entry.root || parts.some(part => !part || part === "." || part === ".." || part.includes(":"))) {
    return { exists: null, error: "Некорректный относительный путь задания" };
  }
  let handle = entry.root;
  for (const part of parts) {
    const result = await probe(handle, part, "directory", signal);
    if (result.exists !== true) return result;
    handle = result.handle;
  }
  return { exists: true, handle };
}

export async function readTaskStatusEntry(entry, { signal } = {}) {
  const directory = await resolveTaskStatusDirectory(entry, signal);
  if (directory.exists === null) return unavailableTaskStatus(new Error(directory.error));
  if (!directory.exists) return {
    hasSolution: false, missingInput: true, hasGifs: false, hasComparison: false, omState: "none", planar2D: false, errors: {},
  };
  return readTaskStatus(directory.handle, { signal });
}

export async function readTaskSolutionEntry(entry, { signal } = {}) {
  const directory = await resolveTaskStatusDirectory(entry, signal);
  const output = directory.exists === true ? await probe(directory.handle, "output3XX", "directory", signal) : directory;
  const summary = await readSolution(output, signal);
  return { ...EMPTY_TASK_STATUS, ...summary.fields,
    errors: summary.error ? { hasSolution: summary.error } : {} };
}
