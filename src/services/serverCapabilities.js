// The deployment selects the network policy. A static Internet build never probes a LAN endpoint.
async function readJson(path, request) {
  const response = await request(path, {
    mode: "same-origin", credentials: "same-origin", cache: "no-store",
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Служба расчётов не ответила.");
  }
  return response.json();
}

const offline = Object.freeze({ deployment: "lan", apiAvailable: false, solverInstalled: null, solverAvailable: false,
  omAvailable: false, omModels: [], queueAvailable: false, authorized: false, canSubmit: false, readyCount: 0 });

function readStation(value) {
  const code = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/u;
  if (!value || ![value.room, value.name, value.lesson].every(part => typeof part === "string" && code.test(part))
    || typeof value.context !== "string" || !/^[0-9A-F]{64}$/u.test(value.context)) return null;
  const { room, name, lesson, context } = value;
  return { room, name, lesson, context };
}

export function stationLabel(station) {
  return `${station.room} · ${station.name} · Занятие ${station.lesson}`;
}

export function serverJobsTitle(workstation) {
  return workstation ? "Расчёты рабочего места" : "Мои серверные расчёты";
}

const registrationPath = "/api/registration";

function hasWorkstationApi(server) {
  return server?.deployment === "lan" && server.accessMode === "workstation" && server.apiAvailable === true;
}

// Only offer enrollment when the LAN API explicitly supports it. A public
// Editor, an older server or an unknown machine role must never initiate it.
export function registrationPrompt(server) {
  if (!hasWorkstationApi(server) || server.isServerHost !== false || server.authorized !== false) return null;
  const action = { href: registrationPath, label: "Зарегистрировать рабочее место" };
  switch (server.registrationState) {
    case "pending": return { ...action, label: "Проверить заявку", notice: "Заявка ожидает подтверждения администратора." };
    case "revoked": return { ...action, notice: "Администратор отозвал регистрацию или отклонил заявку." };
    case "expired": return { ...action, notice: "Срок действия заявки или регистрации истёк." };
    case "unregistered": return { ...action, notice: "Для серверных расчётов зарегистрируйте этот профиль браузера." };
    default: return null;
  }
}

// Quick Start also serves registered users and the administrator. Always stay
// on the Editor's own host, including sites using an external certificate.
export function workstationShortcut(server) {
  if (!hasWorkstationApi(server)) return null;
  if (server.isServerHost === true && server.registrationState === "server") {
    if (server.adminPanelAvailable === true) {
      return { href: "/api/monitor", label: "Монитор серверных расчётов",
        notice: "Общая очередь и листинг Решателя, управление рабочими местами, состояние сервера. Для всех разделов достаточно один раз выбрать файл ключа." };
    }
    // Only older APIs omit the capability and use the standalone registration page.
    if (server.adminPanelAvailable !== undefined) return null;
    return { href: registrationPath + "/admin", label: "Управление рабочими местами",
      notice: "Выберите файл ключа на сервере и сверьте номер заявки с экраном учебного ПК." };
  }
  if (server.isServerHost === false && server.registrationState === "registered" && server.authorized && server.station) {
    return { href: registrationPath, label: "Проверить регистрацию", notice: stationLabel(server.station) };
  }
  const prompt = registrationPrompt(server);
  if (prompt && server.registrationState === "unregistered") {
    return { ...prompt, notice: "Отправьте заявку и покажите её номер администратору." };
  }
  return prompt;
}

export async function readDeployment(request = fetch, base = import.meta.env?.BASE_URL ?? "/") {
  try {
    const profile = await readJson(base + "clark-deployment.json", request);
    if (profile?.deployment === "lan" || profile?.deployment === "internet") return profile.deployment;
  } catch { /* Retry a failed profile read before enabling native calculations. */ }
  // The dev server has no generated deployment file.
  return import.meta.env?.DEV ? "internet" : null;
}

export async function readServerCapabilities(deployment, request = fetch, previousHost = null) {
  if (deployment === null) return { deployment: null, isServerHost: null, canSubmit: false };
  if (deployment !== "lan") return { deployment: "internet", canSubmit: false };
  // Preserve only the machine role, never the station, permissions or queue readiness.
  const unavailable = { ...offline, isServerHost: previousHost };
  try {
    const reply = await readJson("/api/capabilities", request);
    if (reply?.deployment !== "lan" || ![true, false, null].includes(reply.solverInstalled)) return unavailable;
    // Older servers only support domain accounts. Unknown modes cannot grant queue access.
    const accessMode = reply.accessMode === undefined ? "domain" : reply.accessMode;
    let isServerHost = false;
    if (accessMode === "workstation") {
      // The API sees local interface addresses even when Editor is opened by DNS name.
      // A legacy API has no role flag. Only loopback URLs identify its host unambiguously.
      if (typeof reply.isServerHost === "boolean") isServerHost = reply.isServerHost;
      else if (reply.isServerHost === undefined && reply.registrationState == null) {
        isServerHost = previousHost ?? /^(localhost\.?|127\.\d+\.\d+\.\d+|\[::1\])$/iu.test(globalThis.location?.hostname);
      } else return unavailable;
    }
    // Older workstation APIs do not report a registration state. New APIs
    // must confirm both the profile's role and the current station context.
    const registrationState = accessMode === "workstation" ? reply.registrationState ?? null : null;
    const confirmed = registrationState === null || registrationState === (isServerHost ? "server" : "registered");
    const station = accessMode === "workstation" && confirmed && reply.authorized === true ? readStation(reply.station) : null;
    const authorized = accessMode === "domain" ? reply.authorized === true : station !== null;
    // Older servers only understand ordinary calculations. Never infer OM from solver availability.
    const omModels = authorized && reply.omAvailable === true && Array.isArray(reply.omModels)
      ? reply.omModels.filter(model => typeof model === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(model)
        && !model.includes("..")) : [];
    return {
      ...offline,
      apiAvailable: true,
      accessMode,
      isServerHost,
      adminPanelAvailable: reply.adminPanelAvailable === undefined ? undefined
        : isServerHost && registrationState === "server" && reply.adminPanelAvailable === true,
      registrationState,
      station,
      solverInstalled: reply.solverInstalled,
      solverVersion: typeof reply.solverVersion === "string" ? reply.solverVersion : null,
      solverAvailable: reply.solverAvailable === true,
      omAvailable: omModels.length > 0,
      omModels,
      authorized,
      serverCalculationEnabled: reply.serverCalculationEnabled === true,
      queueAvailable: reply.queueAvailable === true,
      canSubmit: authorized && reply.canSubmit === true,
      readyCount: authorized && Number.isSafeInteger(reply.readyCount) && reply.readyCount > 0 ? reply.readyCount : 0,
    };
  } catch { return unavailable; }
}

// The background request reads a count, never the user's files.
export function watchServerCapabilities(update) {
  let stopped = false, running = false, timer, profile, previousHost = null;
  const refresh = async () => {
    if (stopped || running) return;
    running = true;
    try {
      profile ??= await readDeployment();
      if (stopped) return;
      const snapshot = await readServerCapabilities(profile, fetch, previousHost);
      previousHost = snapshot.isServerHost;
      if (!stopped) update(snapshot);
    } finally {
      running = false;
      if (!stopped && profile !== "internet") {
        clearTimeout(timer);
        timer = setTimeout(refresh, document.hidden ? 60000 : 15000);
      }
    }
  };
  const focus = () => { if (profile !== "internet") void refresh(); };
  window.addEventListener("focus", focus);
  void refresh();
  return { refresh, stop() {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener("focus", focus);
  } };
}
