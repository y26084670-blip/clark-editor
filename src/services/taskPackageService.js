import { DIRECTORIES } from "./schemas/common/constants.js";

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
  return entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export async function createTaskPackage({ rootHandle, taskPath }) {
  if (!rootHandle || rootHandle.cloud) throw new Error("Недоступен локальный каталог задания.");
  const parts = validateRelativePath(taskPath);
  const name = parts.at(-1);
  if (parts.length !== 2 || name.length > 120) throw new Error("Ожидается путь «проект/задание» с именем задания до 120 символов.");
  let input = rootHandle;
  for (const part of [...parts, DIRECTORIES.INPUT]) {
    input = await input.getDirectoryHandle(part, { create: false });
  }
  const sources = await collectInput(input);
  for (const fileName of ["general.txt", "conrab.txt"]) {
    if (!sources.some(item => item.path.toLowerCase() === `input3xx/${fileName}`)) {
      throw new Error(`В input3XX отсутствует ${fileName}.`);
    }
  }
  // Hash and upload exactly the same bytes. File-backed File objects can be
  // invalidated by a concurrent save after the hash has already been computed.
  const files = [], blobs = [];
  for (const { path, file } of sources) {
    const bytes = await file.arrayBuffer();
    files.push({ path, size: file.size, sha256: await sha256(bytes) });
    blobs.push(new Blob([bytes]));
  }
  const after = await collectInput(input);
  if (sources.length !== after.length || sources.some(({ path, file }, index) =>
    path !== after[index].path || file.size !== after[index].file.size ||
    file.lastModified !== after[index].file.lastModified)) {
    throw new Error("Исходные данные изменились во время подготовки. Повторите отправку.");
  }
  return { name, files, blobs };
}
