// Проверяется только выбранный диск. Наличие файлов и привязка текущего
// пользователя Windows через clark:// — независимые условия запуска.
async function readMetadata(folder, name) {
  const file = await (await folder.getFileHandle(name)).getFile();
  if (file.size > 64 * 1024) throw new SyntaxError(name);
  return JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
}

export async function inspectLocalSolver(disk) {
  let app;
  try {
    app = await disk.getDirectoryHandle("clark.app");
    const version = await readMetadata(app, "version.json");
    if (version?.schemaVersion !== 1 || version.product !== "clark.app" ||
        typeof version.version !== "string" || !/^\d+\.\d+\.\d+$/.test(version.version)) {
      throw new SyntaxError("version.json");
    }
    const runtime = await readMetadata(await app.getDirectoryHandle("config"), "runtime.json");
    if (runtime?.schemaVersion !== 2 || !Number.isInteger(runtime.mpiRanks) || runtime.mpiRanks <= 0 ||
        typeof runtime.mpiexec !== "string" || !runtime.mpiexec.trim()) {
      throw new SyntaxError("runtime.json");
    }
    const commands = await app.getDirectoryHandle("commands");
    const bin = await (await app.getDirectoryHandle("runtime")).getDirectoryHandle("bin");
    await Promise.all([
      commands.getFileHandle("Invoke-ClarkProtocol.ps1"),
      bin.getFileHandle("clark3XX32.exe"),
      bin.getFileHandle("clark3XX64.exe"),
    ]);
    return { state: "ready", version: version.version, message: "" };
  } catch (error) {
    if (!app && error?.name === "NotFoundError") {
      return { state: "missing", version: null, message: "Решатель на данном ПК не установлен" };
    }
    if (["NotFoundError", "TypeMismatchError", "SyntaxError"].includes(error?.name)) {
      return { state: "incomplete", version: null, message: "Установка Решателя в clark.app неполна или повреждена." };
    }
    return { state: "error", version: null, message: "Не удалось проверить clark.app. Проверьте доступ к файлам Решателя." };
  }
}

export function canSubmitToServer(server, action = "solver") {
  // An older JobServer accepts solver jobs only. Never send it an OM job as a solver job.
  return (action === "solver" || (action === "modelica" && server?.omAvailable === true)) &&
    server?.deployment === "lan" && server.serverCalculationEnabled === true &&
    server.solverInstalled === true && server.solverAvailable === true &&
    server.queueAvailable === true && server.canSubmit === true;
}

// Binding, import and unblocking remain useful on the server even when the queue is down.
export function localLaunchRestriction(server, action = "solver") {
  if (action === "import" || action === "unblock") return "";
  if (server === null || server?.isServerHost === null) return "Ожидается подтверждение роли этого ПК.";
  if (server?.deployment === "lan" && server.isServerHost === true) {
    return "На этом сервере расчёты выполняются только через общую очередь.";
  }
  return "";
}

export function canOpenTaskList(local, server) {
  return local?.state === "ready" || canSubmitToServer(server);
}
