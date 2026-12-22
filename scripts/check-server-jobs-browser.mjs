import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import solid from "vite-plugin-solid";

// Real Solid views and browser file handles. No installed CLARK data or LAN connection is used.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.env.CHECK_OUTPUT || "/tmp/clark-server-jobs-check";
await mkdir(output, { recursive: true });
const fixture = `
import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import { ServerJobsWindow } from "/src/components/tasks/ServerJobsWindow.jsx";
import "/src/App.css";
const disk = await navigator.storage.getDirectory();
const handle = await disk.getDirectoryHandle("clark.projects", { create: true });
const [context, setContext] = createSignal(null);
render(() => <ServerJobsWindow open={!!context()} context={context()} onClose={() => setContext(null)} />, document.body);
window.start = monitor => setContext({ monitor, station: { room: "A101", name: monitor ? "PC01" : "INTEL7",
  lesson: "L01", context: "B".repeat(64) }, catalogs: [{ handle, name: handle.name }] });
window.copies = async () => {
  const project = await handle.getDirectoryHandle("Серверные расчёты");
  const names = [];
  for await (const name of project.keys()) names.push(name);
  return names;
};
window.start(false);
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
  const errors = [], transfers = [], deletions = [];
  page.on("pageerror", e => errors.push(e.message));
  const now = new Date().toISOString();
  const first = { id: "1".repeat(32), name: "Катушка", status: "COMPLETED", calculationType: "solver",
    submittedAt: now, finishedAt: now, receivedAt: now, exitCode: 0, station: "INTEL7", room: "A101", lesson: "L01" };
  const second = { ...first, id: "2".repeat(32), name: "Магнит", receivedAt: null };
  const active = { ...first, id: "3".repeat(32), name: "TEAM24", startedAt: now, finishedAt: null,
    status: "RUNNING", receivedAt: null, exitCode: null };
  const pending = { ...active, id: "4".repeat(32), status: "QUEUED", name: "Задача в очереди", position: 1 };
  let running = active, jobs = [active, pending, second, first];
  const reads = [];
  let iterations = "", log = "Решатель REAL32\nШаг 1\n", polls = 0;
  const validKey = "C".repeat(64);
  const payload = ["input", "STATUS = COMPLETED"];
  const files = ["input3XX/general.txt", "output3XX/_summary_out.txt"].map((path, i) => ({
    path, size: payload[i].length, sha256: createHash("sha256").update(payload[i]).digest("hex"),
  }));
  await page.route("**/api/jobs**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const headers = req.headers();
    const json = (body, status = 200) => route.fulfill({ json: body, status });
    assert.equal(headers["x-clark-context"], "B".repeat(64));
    if (path.startsWith("/api/jobs/monitor")) {
      assert.ok(!req.url().includes(validKey));
      if (headers["x-clark-admin"] !== validKey) return json({ code: "monitor_denied" }, 403);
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
    assert.equal(headers["x-clark-admin"], undefined);
    if (path === "/api/jobs") return json([second, first]);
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
  await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
  await row(first).waitFor();
  assert.equal(await button("Общая очередь").count(), 0);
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
  await page.evaluate(() => window.start(true));
  await page.getByText("Монитор серверных расчётов", { exact: true }).waitFor();
  await row(first).waitFor();
  assert.equal(polls, 0);
  await button("Общая очередь").click();
  const unlock = key => page.locator(".server-monitor-unlock input").setInputFiles({
    name: "workstation-admin.key", mimeType: "application/octet-stream", buffer: Buffer.from(key),
  });
  await unlock("A".repeat(64));
  await page.getByRole("alert").waitFor();
  assert.equal(polls, 0);
  assert.equal(reads.length, 0);
  const initial = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/" + active.id + "/iterations"));
  await unlock(validKey);
  await initial;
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
  assert.equal(await page.getByText("Показана последняя часть журнала").count(), 0);
  await check(first).check();
  await check(active).check();
  await button("Удалить выбранные").click();
  assert.match(await prompt.innerText(), /не получено\s*—\s*1/iu);
  await screenshot("delete");
  await button("Отмена").click();
  assert.equal(deletions.length, 0);
  await button("Удалить выбранные").click();
  await button("Удалить с сервера").click();
  await row(first).waitFor({ state: "hidden" });
  assert.deepEqual(deletions.map(ids => ids.sort()), [[first.id, active.id]]);
  await button("Свои задания").click();
  const previous = polls;
  await page.waitForTimeout(1200);
  assert.equal(polls, previous);
  await button("Общая очередь").click();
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
  assert.equal(await progress.count(), 0);
  assert.deepEqual(reads.find(r => r.id === running.id), { id: running.id, source: "log", offset: 0 });
  await button("Закрыть доступ").click();
  await button("Выбрать файл ключа").waitFor();
  assert.equal(await consoleText.count(), 0);
  await unlock(validKey);
  await row(pending).waitFor();
  await button("Закрыть").click();
  await page.evaluate(() => window.start(true));
  await button("Общая очередь").click();
  await button("Выбрать файл ключа").waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS local job selection, independent copies, cancellation, key, live iterations and log, new run, batched removal and relock");
} finally {
  await browser?.close();
  await server.close();
}
