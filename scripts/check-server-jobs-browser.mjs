import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import solid from "vite-plugin-solid";

// Real Editor dialog, embedded JobServer pages and browser file handles. No installed CLARK data or LAN connection.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.env.CHECK_OUTPUT || "/tmp/clark-server-jobs-check";
await mkdir(output, { recursive: true });
const [shell, js, css, registration] = await Promise.all(
  ["Administration.html", "Monitor.js", "Monitor.css", "Registration.html"]
    .map(name => readFile(root + "server/JobServer/" + name, "utf8"))
);
const administration = shell.replace("/* MONITOR_JS */", () => js).replace("/* MONITOR_CSS */", () => css);
const serverSeat = { room: "A101", name: "PC01", lesson: "L01", context: "B".repeat(64) };
const clientSeat = { room: "A101", name: "INTEL7", lesson: "L01", context: "D".repeat(64) };
const fixture = `
import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import { ServerJobsWindow } from "/src/components/tasks/ServerJobsWindow.jsx";
import "/src/App.css";
const disk = await navigator.storage.getDirectory();
const handle = await disk.getDirectoryHandle("clark.projects", { create: true });
const [context, setContext] = createSignal(null);
render(() => <ServerJobsWindow open={!!context()} context={context()} onClose={() => setContext(null)} />, document.body);
window.start = station => setContext({ station, catalogs: [{ handle, name: handle.name }] });
window.copies = async () => {
  const project = await handle.getDirectoryHandle("Серверные расчёты");
  const names = [];
  for await (const name of project.keys()) names.push(name);
  return names;
};
window.start(${JSON.stringify(clientSeat)});
`;
const server = await createServer({
  root, configFile: false, publicDir: false, cacheDir: output + "/vite-cache",
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  optimizeDeps: { include: ["solid-js", "solid-js/web", "solid-js/store"], entries: ["src/components/tasks/ServerJobsWindow.jsx"] },
  plugins: [solid(), {
    name: "jobs-test",
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== "/") return next();
        res.setHeader("Content-Type", "text/html");
        res.end('<!doctype html><meta charset="utf-8"><body><script type="module" src="/jobs-fixture.jsx"></script>');
      });
    },
    resolveId: id => id === "/jobs-fixture.jsx" ? root + "jobs-fixture.jsx" : null,
    load: id => id === root + "jobs-fixture.jsx" ? fixture : null,
  }],
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
  const page = await browser.newPage({ viewport: { width: 1340, height: 860 } });
  page.setDefaultTimeout(7500);
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const errors = [], transfers = [], deletions = [];
  page.on("pageerror", e => errors.push(e.message));
  const now = new Date().toISOString();
  const first = { id: "1".repeat(32), name: "Катушка", status: "COMPLETED", calculationType: "solver",
    submittedAt: now, finishedAt: now, receivedAt: now, exitCode: 0, station: "INTEL7", room: "A101", lesson: "L01" };
  const second = { ...first, id: "2".repeat(32), name: "Магнит", receivedAt: null };
  const active = { ...first, id: "3".repeat(32), name: "TEAM24", startedAt: now, finishedAt: null,
    status: "RUNNING", receivedAt: null, exitCode: null };
  const pending = { ...active, id: "4".repeat(32), status: "QUEUED", name: "Задача в очереди", position: 1 };
  const local = { ...first, id: "6".repeat(32), name: "Местная задача", station: serverSeat.name };
  let running = active, jobs = [active, pending, second, first, local];
  let editorSeat = clientSeat;
  const status = {
    serverVersion: "1.9.0", serverName: "AMD", deployment: "lan", accessMode: "workstation",
    registrationState: "server", isServerHost: true, authorized: true, station: serverSeat,
    monitorAvailable: true, adminPanelAvailable: true,
    solverInstalled: true, solverAvailable: true, solverVersion: "2.01.10", queueAvailable: true,
    serverCalculationEnabled: true, canSubmit: true, readyCount: 0, omAvailable: true, omModels: ["circuit"],
  };
  const seat = { room: "A101", name: "PC02", lesson: "L01" };
  const request = { id: "ABCD-1234", state: "pending", browser: "Google Chrome", createdAt: now,
    expiresAt: new Date(Date.now() + 600000).toISOString() };
  let registrations = [request], adminRequests = 0, revoked = false, contextChanged = false;
  const reads = [];
  let iterations = "", log = "Решатель REAL32\nШаг 1\n", polls = 0;
  const firstKey = "C".repeat(64);
  let validKey = firstKey;
  const containsKey = value => [firstKey, validKey].some(key => value.toUpperCase().includes(key));
  const payload = ["input", "STATUS = COMPLETED"];
  const files = ["input3XX/general.txt", "output3XX/_summary_out.txt"].map((path, i) => ({
    path, size: payload[i].length, sha256: createHash("sha256").update(payload[i]).digest("hex"),
  }));
  await page.route("**/api/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const headers = req.headers();
    const json = (body, status = 200) => route.fulfill({ json: body, status });
    assert.ok(!containsKey(req.url()) && !containsKey(req.postData() || ""));
    if (["/api/monitor", "/api/registration/admin", "/api/registration"].includes(path)) {
      assert.equal(headers["x-clark-admin"], undefined);
      return route.fulfill({ contentType: "text/html; charset=utf-8",
        headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
            "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" },
        body: path === "/api/registration" ? registration : administration });
    }
    assert.equal(headers["x-clark-request"], "1");
    const change = ["/api/registration/approve", "/api/registration/revoke", "/api/jobs/monitor/delete"].includes(path);
    if (change) {
      assert.equal(req.method(), "POST");
      assert.match(headers["content-type"], /^application\/json/u);
    }
    if (req.method() === "POST") assert.equal(headers.origin, origin);
    const monitor = path.startsWith("/api/jobs/monitor");
    assert.equal(headers["x-clark-context"], monitor ? serverSeat.context :
      path.startsWith("/api/jobs") ? editorSeat.context : undefined);
    if (change || monitor || path === "/api/monitor/status" || path === "/api/registration/list") {
      adminRequests++;
      assert.ok(headers["x-clark-admin"]);
      if (revoked || headers["x-clark-admin"] !== validKey) {
        return json({ code: "monitor_denied", message: "Доступ запрещён." }, 403);
      }
    } else assert.equal(headers["x-clark-admin"], undefined);
    if (path === "/api/monitor/status") return json(status);
    if (path === "/api/registration/status") return json({ state: "registered", station: seat });
    if (path === "/api/registration/list") return json({ stations: [seat], registrations });
    if (path === "/api/registration/approve") {
      assert.deepEqual(req.postDataJSON(), { id: request.id, ...seat });
      registrations = [{ ...request, ...seat, state: "registered" }];
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/registration/revoke") {
      assert.deepEqual(req.postDataJSON(), { id: request.id, state: "registered" });
      registrations = [];
      return route.fulfill({ status: 204 });
    }
    if (monitor) {
      if (contextChanged) return json({ code: "context_changed" }, 409);
      const channel = /^\/api\/jobs\/monitor\/([a-f0-9]{32})\/(iterations|log)$/u.exec(path);
      if (channel) {
        const [, id, source] = channel;
        const offset = Number(url.searchParams.get("offset") || 0);
        reads.push({ id, source, offset });
        if (id === first.id && source === "log") {
          return json({ text: "Конец длинного журнала", next: 70000, more: false, reset: false, truncated: true });
        }
        const data = source === "iterations" ? iterations : log;
        const bytes = Buffer.from(data, "utf8");
        return json({ text: bytes.subarray(offset).toString("utf8"), next: bytes.length, more: false, reset: false });
      }
      if (path.endsWith("/delete")) {
        const { ids } = req.postDataJSON();
        deletions.push(ids);
        jobs = jobs.filter(j => !ids.includes(j.id));
        return json({ deleted: ids, failed: [] });
      }
      polls++;
      return json({ jobs, running, queuedCount: jobs.filter(j => j.status === "QUEUED").length, hasNext: false });
    }
    if (path === "/api/jobs") return json(editorSeat === serverSeat ? [local] : [second, first]);
    const [, , , id, action, index] = path.split("/");
    if (action === "manifest") {
      transfers.push(id);
      return json({ id, status: "COMPLETED", files });
    }
    if (action === "files") return route.fulfill({ body: payload[Number(index)] });
    if (action === "receipt") { if (id === second.id) second.receivedAt = now; return route.fulfill({ status: 204 }); }
    throw new Error("Unexpected request " + path);
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const row = job => page.locator('tr[data-job-id="' + job.id + '"]:visible');
  const screenshot = name => page.screenshot({ path: output + "/" + name + ".png" });
  const personalOnly = async station => {
    await page.getByRole("heading", { name: "Расчёты рабочего места", exact: true }).waitFor();
    assert.ok((await page.locator(".server-jobs-station").innerText()).includes(station.name));
    assert.equal(await page.locator('input[type="file"], .server-monitor').count(), 0);
    assert.equal(await button("Общая очередь").count(), 0);
    assert.equal(await button("Монитор расчётов").count(), 0);
    assert.equal(adminRequests, 0);
  };
  await page.goto(origin);
  await row(first).waitFor();
  await personalOnly(clientSeat);
  assert.equal(await row(local).count(), 0);
  assert.equal(await button("Получить все готовые").count(), 0);
  assert.equal(await button("Повторно").count(), 1);
  assert.ok(await button("Повторно").isDisabled());
  await page.getByText("Список заданий на сервере", { exact: true }).waitFor();
  const select = page.getByRole("combobox", { name: "Каталог для загрузки серверных расчетов", exact: true });
  assert.equal(await select.inputValue(), "clark.projects");
  assert.ok(await select.evaluate(node => Math.abs(node.clientWidth - node.parentElement.clientWidth) <= 3));
  assert.equal(await page.getByText("/ Серверные расчёты", { exact: true }).count(), 0);
  await row(first).click();
  await screenshot("client");
  await button("Повторно").click();
  const prompt = page.locator(".server-jobs-repeat[open]");
  assert.match(await prompt.innerText(), /Катушка.*полностью скопирован/su);
  await screenshot("confirm");
  await button("Отмена").click();
  assert.equal(transfers.length, 0);
  await button("Повторно").click();
  await button("Подтвердить").click();
  await page.getByRole("status").filter({ hasText: "Сохранено в" }).waitFor();
  assert.deepEqual(transfers, [first.id]);
  assert.equal((await page.evaluate(() => window.copies())).length, 1);
  await button("Получить").click();
  await row(second).locator("input[type=radio]").waitFor();
  await row(first).click();
  await row(second).click();
  await button("Повторно").click();
  assert.match(await prompt.innerText(), /Магнит/);
  await button("Подтвердить").click();
  await page.getByRole("status").filter({ hasText: second.id + "_2" }).waitFor();
  assert.deepEqual(transfers, [first.id, second.id, second.id]);
  assert.equal((await page.evaluate(() => window.copies())).length, 3);
  await button("Закрыть").click();
  editorSeat = serverSeat;
  await page.evaluate(station => window.start(station), serverSeat);
  await row(local).waitFor();
  await personalOnly(serverSeat);
  assert.equal(await row(first).count(), 0);
  await screenshot("editor-amd");

  const unlock = key => page.locator("#keyFile").setInputFiles({
    name: "workstation-admin.key", mimeType: "application/octet-stream", buffer: Buffer.from(key),
  });
  const noSavedKey = async () => {
    assert.equal(await page.locator("#keyFile").inputValue(), "");
    const saved = await page.context().storageState({ indexedDB: true });
    const current = await page.evaluate(() => JSON.stringify([sessionStorage, document.documentElement.outerHTML, location.href]));
    assert.ok(!containsKey(JSON.stringify([saved, current])));
  };
  const locked = async () => {
    await button("Выбрать файл ключа").waitFor();
    assert.equal(await button("Завершить управление").count(), 0);
    assert.equal(await page.locator("[data-job-id], #pending li, #active li, #status dd").count(), 0);
    assert.doesNotMatch(await page.locator("body").textContent(), /Модель цепи|ABCD-1234/);
    await noSavedKey();
  };
  await page.goto(origin + "/api/monitor");
  await locked();
  assert.equal(adminRequests, 0);
  await screenshot("locked");
  await unlock("A".repeat(64));
  await page.getByRole("alert").waitFor();
  await locked();
  assert.equal(adminRequests, 1);
  assert.equal(polls, 0);
  assert.equal(reads.length, 0);
  const initial = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/" + active.id + "/iterations"));
  await unlock(validKey);
  await initial;
  await row(local).waitFor();
  await row(first).waitFor();
  await noSavedKey();
  assert.equal(await button("Повторно").count(), 0);
  assert.equal(await button("Получить").count(), 0);
  const consoleText = page.locator("pre.server-monitor-output");
  const progress = button("Ход расчёта"), listing = button("Листинг Решателя");
  await consoleText.filter({ hasText: "Ожидание первой записи в prot-iter.txt" }).waitFor();
  assert.equal(await progress.getAttribute("aria-pressed"), "true");
  assert.ok(reads.every(r => r.source === "iterations"));
  iterations = "idtk = 0 (10)\nНормальное состояние (воздух)\n1\t0.25\n";
  await consoleText.filter({ hasText: "воздух" }).waitFor();
  const byteCount = Buffer.byteLength(iterations);
  iterations += "100\t0.018\n";
  await consoleText.filter({ hasText: "0.018" }).waitFor();
  assert.equal(await consoleText.textContent(), iterations);
  assert.ok(reads.some(r => r.source === "iterations" && r.offset === byteCount));
  await screenshot("iterations");
  await listing.click();
  await consoleText.filter({ hasText: "Шаг 1" }).waitFor();
  const iterationRequests = reads.filter(r => r.source === "iterations").length;
  const logBytes = Buffer.byteLength(log);
  iterations += "200\t0.007\n";
  log += "Шаг 2. Невязка 0,001\n";
  await consoleText.filter({ hasText: "Шаг 2" }).waitFor();
  assert.equal(await consoleText.textContent(), log);
  assert.ok(reads.some(r => r.source === "log" && r.offset === logBytes));
  assert.equal(reads.filter(r => r.source === "iterations").length, iterationRequests);
  assert.equal(await listing.getAttribute("aria-pressed"), "true");
  await screenshot("monitor");
  await button("Развернуть листинг").click();
  assert.ok(!await row(active).count());
  await button("Свернуть листинг").click();
  const check = job => row(job).getByRole("checkbox");
  assert.ok(await check(active).isDisabled() && await check(pending).isDisabled());
  running = null;
  Object.assign(active, { status: "COMPLETED", finishedAt: now, exitCode: 0 });
  log += "Конец\n";
  await consoleText.filter({ hasText: "Конец" }).waitFor();
  assert.equal(await consoleText.textContent(), log);
  await progress.click();
  await consoleText.filter({ hasText: "0.007" }).waitFor();
  assert.equal(await consoleText.textContent(), iterations);
  await row(first).getByRole("button", { name: "Листинг" }).click();
  await page.getByText("Показана последняя часть журнала").waitFor();
  assert.equal(await consoleText.textContent(), "Конец длинного журнала");
  await row(active).getByRole("button", { name: "Листинг" }).click();
  await consoleText.filter({ hasText: "Шаг 1" }).waitFor();
  assert.ok(await page.getByText("Показана последняя часть журнала").isHidden());
  await check(first).check();
  await check(active).check();
  await button("Удалить выбранные").click();
  assert.match(await page.locator("dialog[open]").innerText(), /не получено\s*—\s*1/iu);
  await screenshot("delete");
  await button("Отмена").click();
  assert.equal(deletions.length, 0);
  await button("Удалить выбранные").click();
  await button("Удалить с сервера").click();
  await row(first).waitFor({ state: "hidden" });
  assert.deepEqual(deletions.map(ids => ids.sort()), [[first.id, active.id]]);
  await button("Управление рабочими местами").click();
  await page.locator("#pending select").waitFor();
  const previous = polls;
  await page.locator("#pending select").selectOption({ index: 1 });
  await screenshot("stations");
  const confirm = async label => {
    const dialog = page.waitForEvent("dialog");
    const click = button(label).click();
    const question = await dialog;
    assert.ok(question.message().includes(request.id) && question.message().includes(seat.name));
    await question.accept();
    await click;
  };
  await confirm("Подтвердить");
  await page.locator("#active").getByText(request.id).waitFor();
  await confirm("Отозвать");
  await page.locator("#active li").waitFor({ state: "detached" });
  assert.deepEqual(registrations, []);
  await button("Состояние сервера").click();
  for (const value of [status.serverName, status.serverVersion, status.solverVersion]) {
    await page.locator("#status").getByText(value, { exact: true }).waitFor();
  }
  await screenshot("status");
  await noSavedKey();
  await page.waitForTimeout(1200);
  assert.equal(polls, previous);
  await button("Монитор расчётов").click();
  await row(pending).waitFor();
  await row(second).getByRole("button", { name: "Листинг" }).click();
  await consoleText.filter({ hasText: "Шаг 1" }).waitFor();
  // A new run must replace the historical listing with its own progress, starting at its own byte zero.
  iterations = "idtk = 0 (3)\n";
  running = Object.assign(pending, { status: "RUNNING", startedAt: new Date().toISOString(), position: null });
  await consoleText.filter({ hasText: "idtk = 0 (3)" }).waitFor();
  assert.equal(await progress.getAttribute("aria-pressed"), "true");
  assert.equal(await consoleText.textContent(), iterations);
  assert.deepEqual(reads.find(r => r.id === pending.id), { id: pending.id, source: "iterations", offset: 0 });
  running = null;
  Object.assign(pending, { status: "COMPLETED", finishedAt: new Date().toISOString(), exitCode: 0 });
  iterations += "idtk = 3 (3)\n";
  await consoleText.filter({ hasText: "idtk = 3 (3)" }).waitFor();
  assert.equal(await consoleText.textContent(), iterations);
  running = { ...active, id: "5".repeat(32), calculationType: "modelica", status: "RUNNING",
    name: "Цепь", startedAt: new Date().toISOString(), finishedAt: null, exitCode: null };
  jobs.unshift(running);
  log = "Модель цепи\n";
  await consoleText.filter({ hasText: "Модель цепи" }).waitFor();
  assert.ok(await progress.isHidden());
  assert.deepEqual(reads.find(r => r.id === running.id), { id: running.id, source: "log", offset: 0 });
  await button("Завершить управление").click();
  await locked();
  validKey = "E".repeat(64);
  await unlock(validKey);
  await row(pending).waitFor();
  revoked = true;
  await locked();
  revoked = false;
  await unlock(validKey);
  await consoleText.filter({ hasText: "Модель цепи" }).waitFor();
  contextChanged = true;
  await button("Обновить").click();
  await locked();
  await page.getByRole("alert").filter({ hasText: "занятие" }).waitFor();
  contextChanged = false;
  // The old workstation URL must still open the registration tab, without loading the queue first.
  registrations = [request];
  const beforeLegacy = polls;
  await page.goto(origin + "/api/registration/admin");
  await locked();
  await unlock(validKey);
  await page.locator("#pending select").waitFor();
  assert.equal(polls, beforeLegacy);
  await button("Монитор расчётов").click();
  await consoleText.filter({ hasText: "Модель цепи" }).waitFor();
  const beforeReload = adminRequests;
  await page.reload();
  await locked();
  assert.equal(adminRequests, beforeReload);
  // A missing server seat disables the job queue, but must not prevent registration management.
  Object.assign(status, { monitorAvailable: false, authorized: false, station: null,
    registrationState: "unavailable", canSubmit: false, omAvailable: false, omModels: [] });
  const beforeUnavailable = polls;
  await page.goto(origin + "/api/registration/admin");
  await unlock(validKey);
  await page.locator("#pending select").waitFor();
  assert.ok(await button("Монитор расчётов").isDisabled());
  await page.goto(origin + "/api/monitor");
  await locked();
  await unlock(validKey);
  await page.locator("#status").getByText(status.serverVersion).waitFor();
  assert.ok(await button("Монитор расчётов").isDisabled());
  assert.equal(polls, beforeUnavailable);
  await button("Завершить управление").click();
  await locked();
  const beforeClient = adminRequests;
  await page.goto(origin + "/api/registration");
  await page.getByText("Рабочее место зарегистрировано").waitFor();
  assert.equal(await page.locator("#keyFile, #pending, #monitor").count(), 0);
  assert.equal(await page.getByRole("link", { name: "Открыть Editor" }).getAttribute("href"), "/clark-editor/");
  assert.equal(adminRequests, beforeClient);
  assert.deepEqual(errors, []);
  console.log("PASS personal jobs on both hosts, copies and cancellation, standalone monitor, live iterations and log, " +
    "new run, removal, one key for three sections, approval, revocation, sign-out, reload and legacy URL");
} finally {
  await browser?.close();
  await server.close();
}
