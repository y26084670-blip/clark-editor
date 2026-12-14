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
  queueAvailable: false, authorized: false, canSubmit: false, readyCount: 0 });

export async function readDeployment(request = fetch, base = import.meta.env?.BASE_URL ?? "/") {
  try {
    const profile = await readJson(base + "clark-deployment.json", request);
    return profile?.deployment === "lan" ? "lan" : "internet";
  } catch { return "internet"; }
}

export async function readServerCapabilities(deployment, request = fetch) {
  if (deployment !== "lan") return { deployment: "internet", canSubmit: false };
  try {
    const reply = await readJson("/api/capabilities", request);
    if (reply?.deployment !== "lan" || ![true, false, null].includes(reply.solverInstalled)) return offline;
    const authorized = reply.authorized === true;
    return {
      ...offline,
      apiAvailable: true,
      solverInstalled: reply.solverInstalled,
      solverVersion: typeof reply.solverVersion === "string" ? reply.solverVersion : null,
      solverAvailable: reply.solverAvailable === true,
      authorized,
      serverCalculationEnabled: reply.serverCalculationEnabled === true,
      queueAvailable: reply.queueAvailable === true,
      canSubmit: authorized && reply.canSubmit === true,
      readyCount: authorized && Number.isSafeInteger(reply.readyCount) && reply.readyCount > 0 ? reply.readyCount : 0,
    };
  } catch { return offline; }
}

// The background request reads a count, never the user's files.
export function watchServerCapabilities(update) {
  let stopped = false, running = false, timer, profile;
  const refresh = async () => {
    if (stopped || running) return;
    running = true;
    try {
      profile ??= await readDeployment();
      if (stopped) return;
      const snapshot = await readServerCapabilities(profile);
      if (!stopped) update(snapshot);
    } finally {
      running = false;
      if (!stopped && profile === "lan") {
        clearTimeout(timer);
        timer = setTimeout(refresh, document.hidden ? 60000 : 15000);
      }
    }
  };
  const focus = () => { if (profile === "lan") void refresh(); };
  window.addEventListener("focus", focus);
  void refresh();
  return { refresh, stop() {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener("focus", focus);
  } };
}
