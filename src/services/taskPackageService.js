import { DIRECTORIES } from "./schemas/common/constants.js";
import { OM_SELECTION_FILE, OM_DISABLED_SELECTION_FILE, parseOMJson, validateOMSelection } from "./omClientService.js";

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_FILES = 4096;
const RESERVED = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]) *(?:\.|$)/iu;
const EXECUTABLE = /\.(?:exe|com|bat|cmd|ps1|dll|vbs|js|lnk|msi|scr|hta)$/iu;

// Paths in manifests always use "/" and must be safe on the receiving Windows host.
export function validateRelativePath(path) {
  const parts = typeof path === "string" ? path.split("/") : [];
  if (!parts.length || parts.length > 12 || path.length > 240 ||
      parts.some(part => !part || part !== part.trim() || part.endsWith(".") ||
        /[<>:"\\|?*\u0000-\u001f]/u.test(part) || RESERVED.test(part))) {
    throw new Error("Недопустимый относительный путь в пакете задания.");
  }
  return parts;
}

export async function sha256(blob) {
  const bytes = blob instanceof ArrayBuffer ? blob : await blob.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

async function collectInput(input) {
  const entries = [];
  let size = 0;
  async function visit(directory, prefix) {
    const names = new Set();
    for await (const [name, handle] of directory.entries()) {
      if (validateRelativePath(name).length !== 1) throw new Error("Некорректное имя файла.");
      const path = `${prefix}/${name}`;
      validateRelativePath(path);
      const key = name.normalize("NFC").toUpperCase();
      if (names.has(key)) throw new Error(`Повторяющееся имя «${path}».`);
      names.add(key);
      if (handle.kind === "directory") {
        await visit(handle, path);
      } else if (handle.kind === "file" && !EXECUTABLE.test(name)) {
        if (entries.length >= MAX_FILES) throw new Error("В input3XX больше 4096 файлов.");
        const file = await handle.getFile();
        size += file.size;
        if (size > MAX_BYTES) throw new Error("Размер исходных данных превышает 128 МиБ.");
        entries.push({ path, file });
      }
    }
  }
  await visit(input, DIRECTORIES.INPUT);
  for (const fileName of ["general.txt", "conrab.txt"]) {
    if (!entries.some(item => item.path.toLowerCase() === `input3xx/${fileName}`)) {
      throw new Error(`В input3XX отсутствует ${fileName}.`);
    }
  }
  return entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

async function openTaskInput({ rootHandle, taskPath }) {
  if (!rootHandle || rootHandle.cloud) throw new Error("Недоступен локальный каталог задания.");
  const parts = validateRelativePath(taskPath);
  const name = parts.at(-1);
  if (parts.length !== 2 || name.length > 120) throw new Error("Ожидается путь «проект/задание» с именем задания до 120 символов.");
  let input = rootHandle;
  for (const part of [...parts, DIRECTORIES.INPUT]) {
    input = await input.getDirectoryHandle(part, { create: false });
  }
  return { name, input };
}

async function validateCalculation(sources, { calculationType = "solver", omModels = [] }) {
  const files = new Map(sources.map(({ path, file }) => [path.toLowerCase(), file]));
  const get = name => files.get(`input3xx/${name.toLowerCase()}`);
  const active = get(OM_SELECTION_FILE);
  if (active && get(OM_DISABLED_SELECTION_FILE)) {
    throw new Error("В input3XX одновременно найдены om-client.json и _om-client.json.");
  }
  if (calculationType === "solver") {
    if (active) throw new Error("Включена ОМ-модель. Выберите запуск OM клиента или исключите задание из списка.");
    return;
  }
  if (calculationType !== "modelica") throw new Error("Неизвестный тип серверного расчёта.");
  if (!active) throw new Error("Для запуска OM клиента включите ОМ-модель в input3XX/om-client.json.");
  async function read(name, firstLine = false) {
    const file = get(name);
    if (!file) throw new Error(`В input3XX отсутствует ${name}.`);
    if (file.size > 4 * 1024 * 1024) throw new Error(`${name} превышает 4 МиБ.`);
    const text = await file.text();
    return parseOMJson(firstLine ? text.split(/[\r\n]/u, 1)[0] : text, name);
  }
  const selection = validateOMSelection(await read(OM_SELECTION_FILE));
  if (!omModels.includes(selection.model)) {
    throw new Error(`На сервере недоступна ОМ-модель «${selection.model}».`);
  }
  if ((await read("general.txt", true))?.doubleFloat !== true) {
    throw new Error("Для запуска OM клиента требуется REAL64 (doubleFloat=true в первой строке general.txt).");
  }
  for (const name of [selection.dataFile, selection.couplingFile]) {
    const value = await read(name);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`В ${name} ожидается объект JSON.`);
  }
}

// Before uploading the first task, inspect every selected directory. Only OM settings
// need to be read here. Large data sets are copied and hashed one task at a time.
export async function checkServerTask(entry, options = {}) {
  const { input } = await openTaskInput(entry);
  await validateCalculation(await collectInput(input), options);
}

export async function createTaskPackage(entry, options = {}) {
  const { name, input } = await openTaskInput(entry);
  const sources = await collectInput(input);
  // Hash and upload exactly the same bytes. File-backed File objects can be
  // invalidated by a concurrent save after the hash has already been computed.
  const files = [], blobs = [];
  for (const { path, file } of sources) {
    const bytes = await file.arrayBuffer();
    files.push({ path, size: file.size, sha256: await sha256(bytes) });
    blobs.push(new Blob([bytes]));
  }
  // Recheck the frozen bytes even if a selector was edited after checking the list.
  await validateCalculation(files.map(({ path }, i) => ({ path, file: blobs[i] })), options);
  const after = await collectInput(input);
  if (sources.length !== after.length || sources.some(({ path, file }, index) =>
    path !== after[index].path || file.size !== after[index].file.size ||
    file.lastModified !== after[index].file.lastModified)) {
    throw new Error("Исходные данные изменились во время подготовки. Повторите отправку.");
  }
  return { name, files, blobs };
}
