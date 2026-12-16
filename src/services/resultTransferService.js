import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { validateRelativePath } from "./taskPackageService.js";
import { serverRequest } from "./serverJobService.js";

const PROJECT = "Серверные расчёты";
const MARKER = "clark.transfer.json";
const SUMMARY = "output3XX/_summary_out.txt";
const OM_LATEST = "outputOM/latest.json";
const OM_FILES = new Set(["run.json", "results.json", "client-success.json", "report.html",
  "iterations.tsv", "dynamic-probes.tsv", "field-prot-iter.txt", "field-timing.txt", "field-_summary_out.txt"]);
const TERMINAL = ["COMPLETED", "FAILED", "TERMINATED"];
const canonical = path => path.normalize("NFC").toUpperCase();

function validateOMResult(records) {
  const files = new Set();
  let run, hasData = false;
  for (const { parts, path, size } of records) {
    if (parts[0] !== "outputOM" || path === OM_LATEST) continue;
    const [, directory, name] = parts;
    if (parts.length !== 3 || !/^run-\d{8}-\d{6}-[a-f0-9]{8}$/u.test(directory) || (run && directory !== run)) {
      throw new Error("Недопустимый каталог результатов ОМ.");
    }
    run = directory;
    if (!OM_FILES.has(name)) {
      if (hasData || !size || OM_FILES.has(name.toLowerCase()) || name.includes("..") ||
          !/^[A-Za-z0-9][A-Za-z0-9._-]{0,123}\.tsv$/i.test(name)) {
        throw new Error("Недопустимый файл в результатах ОМ.");
      }
      hasData = true;
    }
    if (size) files.add(name);
  }
  if (!hasData || !records.some(item => item.path === OM_LATEST && item.size) ||
      !["run.json", "results.json", "client-success.json"].every(name => files.has(name))) {
    throw new Error("Сервер вернул неполные результаты ОМ.");
  }
}

function validateManifest(job, manifest) {
  if (job.id !== manifest?.id || manifest.status !== job.status || !Array.isArray(manifest.files)) {
    throw new Error("Список файлов не соответствует выбранному расчёту.");
  }
  const names = new Map(), directories = new Set();
  const om = job.calculationType === "modelica" && job.status === "COMPLETED";
  const records = manifest.files.map(({ path, size, sha256: digest }, index) => {
    const parts = validateRelativePath(path);
    if ((!["input3XX", "output3XX"].includes(parts[0]) && !(om && parts[0] === "outputOM")) || parts.length < 2 ||
        !Number.isSafeInteger(size) || size < 0 || !/^[a-f0-9]{64}$/i.test(digest) ||
        /\.(?:exe|com|bat|cmd|ps1|dll|vbs|js|lnk|msi|scr|hta)$/i.test(path)) {
      throw new Error("Недопустимый файл в ответе сервера.");
    }
    const key = canonical(path);
    if (names.has(key)) throw new Error("В списке результатов совпадают имена файлов.");
    names.set(key, path);
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      if (names.has(canonical(prefix)) && !directories.has(prefix)) {
        throw new Error("В списке результатов конфликтуют имена каталогов.");
      }
      names.set(canonical(prefix), prefix);
      directories.add(prefix);
    }
    return { path, size, digest: digest.toLowerCase(), parts, index };
  });
  const summary = records.find(item => item.path === SUMMARY);
  if (!summary?.size || !records.some(item => item.path.startsWith("input3XX/"))) {
    throw new Error("В ответе сервера нет исходных данных или сводки расчёта.");
  }
  if (om) validateOMResult(records);
  // Publish the OM pointer only after its data, and the overall completion marker last.
  const ordered = records.filter(item => item !== summary && item.path !== OM_LATEST);
  if (om) ordered.push(records.find(item => item.path === OM_LATEST));
  ordered.push(summary);
  const fingerprint = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(records))));
  return { ordered, directories, fingerprint };
}

async function verifyStream(stream, record, writer) {
  const hash = sha256.create();
  let count = 0;
  if (stream) {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        count += value.byteLength;
        if (count > record.size) throw new Error(`Превышен размер файла «${record.path}».`);
        hash.update(value);
        if (writer) await writer.write(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally { reader.releaseLock(); }
  }
  return count === record.size && bytesToHex(hash.digest()) === record.digest;
}

async function writeMarker(handle, state) {
  const stream = await handle.createWritable({ mode: "exclusive" });
  try {
    await stream.write(JSON.stringify(state));
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => {});
    throw error;
  }
}

// Reuse only a matching, unfinished transfer. Any user edits, added files or
// conflicting names cause a new destination to be chosen without touching the old one.
async function resumeCopy(directory, job, manifest) {
  let marker, state;
  try {
    marker = await directory.getFileHandle(MARKER);
    const file = await marker.getFile();
    if (file.size > 4096) return null;
    state = JSON.parse(await file.text());
  } catch (error) {
    if (["NotFoundError", "TypeMismatchError", "SyntaxError"].includes(error.name)) return null;
    throw error;
  }
  if (state?.id !== job.id || state.fingerprint !== manifest.fingerprint ||
      !(state.phase === "receiving" || (state.phase === "stored" && !job.receivedAt))) return null;
  const expected = new Map(manifest.ordered.map(record => [record.path, record]));
  const verified = new Set();
  async function check(parent, prefix = "") {
    for await (const [name, handle] of parent.entries()) {
      const path = prefix + name;
      if (path === MARKER) continue;
      if (handle.kind === "directory") {
        if (!manifest.directories.has(path) || !await check(handle, path + "/")) return false;
        continue;
      }
      const record = expected.get(path);
      if (!record) return false;
      const file = await handle.getFile();
      if (state.pending?.path === path && !file.size && file.lastModified === state.pending.stamp) continue;
      if (file.size !== record.size || !await verifyStream(file.stream(), record)) return false;
      verified.add(path);
    }
    return true;
  }
  if (!await check(directory)) return null;
  if (verified.size !== expected.size && (state.phase === "stored" || verified.has(SUMMARY))) return null;
  return { directory, marker, verified, pending: state.pending };
}

async function chooseCopy(catalog, job, manifest) {
  const project = await catalog.getDirectoryHandle(PROJECT, { create: true });
  const existing = new Map();
  for await (const [name, item] of project.entries()) existing.set(canonical(name), item);
  let base = String(job.name ?? "").replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").trim() || "Задание";
  for (let i = 1; ; i++) {
    const suffix = "__" + job.id + (i > 1 ? "_" + i : "");
    let name = base.slice(0, 120 - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix;
    try { validateRelativePath(name); } catch { base = "_" + base; continue; }
    const item = existing.get(canonical(name));
    if (item) {
      if (item.kind !== "directory") continue;
      const copy = await resumeCopy(item, job, manifest);
      if (copy) return { ...copy, path: PROJECT + "/" + item.name };
      continue;
    }
    const directory = await project.getDirectoryHandle(name, { create: true });
    // Another actor may have created the directory after the listing.
    if (!(await directory.entries().next()).done) continue;
    const marker = await directory.getFileHandle(MARKER, { create: true });
    return { directory, marker, verified: new Set(), path: PROJECT + "/" + name };
  }
}

async function downloadFile(copy, state, record, endpoint, options) {
  let folder = copy.directory;
  for (const part of record.parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part, { create: true });
  const name = record.parts.at(-1);
  let handle;
  try {
    handle = await folder.getFileHandle(name);
    if (copy.pending?.path !== record.path || (await handle.getFile()).lastModified !== copy.pending.stamp) {
      throw new Error("В каталоге получения появился посторонний файл.");
    }
  } catch (error) {
    if (error.name !== "NotFoundError") throw error;
    handle = await folder.getFileHandle(name, { create: true });
  }
  const before = await handle.getFile();
  if (before.size) throw new Error("Файл назначения уже занят.");
  // A cancelled File System Access write leaves its initial empty entry.
  // Remember precisely that entry so retries never overwrite a modified copy.
  await writeMarker(copy.marker, { ...state, pending: { path: record.path, stamp: before.lastModified } });
  const writer = await handle.createWritable({ mode: "exclusive" });
  try {
    const response = await serverRequest(endpoint + "/files/" + record.index, options);
    if (!await verifyStream(response.body, record, writer)) {
      throw new Error(`Не совпадает размер или контрольная сумма «${record.path}».`);
    }
    const current = await handle.getFile();
    if (current.size || current.lastModified !== before.lastModified) throw new Error("Файл назначения изменён.");
    options.signal?.throwIfAborted();
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

async function receive(job, catalog, options) {
  const endpoint = "/api/jobs/" + job.id;
  const response = await serverRequest(endpoint + "/manifest", options);
  const manifest = validateManifest(job, await response.json());
  options.signal?.throwIfAborted();
  const copy = await chooseCopy(catalog, job, manifest);
  const state = { id: job.id, fingerprint: manifest.fingerprint, phase: "receiving" };
  for (const record of manifest.ordered) {
    options.signal?.throwIfAborted();
    if (!copy.verified.has(record.path)) await downloadFile(copy, state, record, endpoint, options);
  }
  await writeMarker(copy.marker, { ...state, phase: "stored" });
  try {
    await serverRequest(endpoint + "/receipt", { method: "POST", ...options });
  } catch (error) {
    if (error.contextChanged) throw error;
    return { path: copy.path, warning: "Файлы сохранены. Сервер не подтвердил получение. Повторите получение для отправки подтверждения." };
  }
  return { path: copy.path, warning: "" };
}

export async function receiveServerResult(job, catalogHandle, { stationContext, signal } = {}) {
  if (!/^[0-9a-f]{32}$/u.test(job?.id) || !TERMINAL.includes(job.status)) {
    throw new Error("Результат расчёта ещё не доступен.");
  }
  if (!catalogHandle?.getDirectoryHandle || catalogHandle.cloud) throw new Error("Выберите локальный каталог с проектами.");
  try {
    const permission = { mode: "readwrite" };
    if (catalogHandle.queryPermission && await catalogHandle.queryPermission(permission) !== "granted" &&
        await catalogHandle.requestPermission?.(permission) !== "granted") {
      throw new Error("Разрешите запись в выбранный каталог и повторите получение.");
    }
    const run = () => receive(job, catalogHandle, { stationContext, signal });
    const locks = globalThis.navigator?.locks;
    return await (locks ? locks.request("clark.receive/" + job.id, run) : run());
  } catch (error) {
    if (error.contextChanged) throw error;
    if (["NotAllowedError", "SecurityError", "NoModificationAllowedError"].includes(error.name)) {
      throw new Error("Нет доступа к каталогу или файл занят. Проверьте права на запись.", { cause: error });
    }
    if (error.name === "QuotaExceededError") throw new Error("Недостаточно места для результатов расчёта.", { cause: error });
    throw new Error(`Получение результатов прервано. ${error.message}`, { cause: error });
  }
}
