import { createServer } from "vite";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const server = await createServer({ root, server: { host: "127.0.0.1", port: 0 }, plugins: [{
  name: "task-queue-fixture", configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url !== "/__task-queue") return next();
      res.setHeader("Content-Type", "text/html");
      res.end(await server.transformIndexHtml(req.url,
        '<html><body><div id="root"></div><script type="module" src="/test/browser/taskQueue.fixture.jsx"></script></body></html>'));
    });
  },
}] });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
  headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const viewport = { width: Number(process.env.QUEUE_VIEWPORT_WIDTH ?? 1600), height: Number(process.env.QUEUE_VIEWPORT_HEIGHT ?? 960) };
const context = await browser.newContext({ viewport });
const page = await context.newPage();
let viewer;
page.setDefaultTimeout(15000);
await page.addInitScript(() => localStorage.setItem("e3d.generalInformation.openAtStartup", "false"));
const errors = []; page.on("pageerror", error => errors.push(error.message));
let checks = 0;
const check = (name, result) => { assert.ok(result, name); checks++; console.log("PASS", name); };
const queue = page.locator(".task-launch-window"), list = queue.locator(".task-launch-list");
const rows = queue.locator(".task-launch-row");
const start = queue.getByRole("button", { name: "Выполнить", exact: true });
const refresh = queue.getByRole("button", { name: "Обновить состояние расчета заданий", exact: true });
const copy = queue.getByRole("button", { name: "Копировать список заданий", exact: true });
const button = name => page.getByRole("button", { name, exact: true });
const browse = button("Просмотр каталога с проектами");
const refreshProjects = button("Обновить список проектов");
const refreshTasks = button("Обновить список заданий");
const showInViewer = button("Выбрать в Viewer");

async function openViewerPeer() {
  viewer = await context.newPage();
  const url = new URL("/__task-queue-viewer", page.url()).href;
  await viewer.route(url, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await viewer.goto(url);
  await viewer.evaluate(async () => {
    const { createTaskSelectionChannel, readTaskSelection } = await import("/src/services/taskSelectionChannel.js");
    const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("task-queue-test");
    const channel = createTaskSelectionChannel({ app: "viewer", async onSelection(request) {
      const { root, project, task } = await readTaskSelection(null, request, { diskHandle: disk });
      document.body.textContent = [root.name, project.name, task.name].join("/");
    } });
    window.selectInEditor = async (catalog, projectName) => channel.select({
      diskHandle: disk, baseHandle: await disk.getDirectoryHandle(catalog), projectName, taskName: "Задание",
    });
  });
}

const selectInEditor = (catalog, project) => viewer.evaluate(([c, p]) => window.selectInEditor(c, p), [catalog, project]);

async function addDirectory(path, name) {
  await page.evaluate(async ({ path, name }) => {
    let parent = await navigator.storage.getDirectory();
    for (const part of ["task-queue-test", ...path]) parent = await parent.getDirectoryHandle(part);
    await parent.getDirectoryHandle(name, { create: true });
  }, { path, name });
}

async function checkQueueNavigation(catalog, project) {
  const queueText = await page.evaluate(() => queueFixture.read("clark.tasks.txt"));
  const loaded = await page.evaluate(() => queueFixture.loadedPath());
  await selectInEditor(catalog, project);
  const selected = page.locator("#listTask .selected .task-status-label");
  assert.equal(await page.locator("#projectCatalog").inputValue(), catalog);
  assert.equal(await page.locator("#listProject").inputValue(), project);
  assert.equal((await selected.textContent()).trim(), "Задание");

  await page.evaluate(() => {
    window.browsedCatalog = null;
    window.showOpenFilePicker = async ({ startIn }) => { window.browsedCatalog = startIn.name; return []; };
  });
  await browse.click();
  assert.equal(await page.evaluate(() => window.browsedCatalog), catalog);
  await addDirectory([catalog], "Добавленный проект");
  await refreshProjects.click();
  await page.locator('#listProject option[value="Добавленный проект"]').waitFor({ state: "attached" });
  await addDirectory([catalog, project], "Добавленное задание");
  await refreshTasks.click();
  await page.locator("#listTask").getByText("Добавленное задание", { exact: true }).waitFor();
  assert.equal((await selected.textContent()).trim(), "Задание");

  await showInViewer.click();
  await viewer.getByText([catalog, project, "Задание"].join("/"), { exact: true }).waitFor();
  check(`navigation preserves the queue and loaded model in ${catalog}/${project}`, await queue.isVisible()
    && await page.evaluate(() => queueFixture.read("clark.tasks.txt")) === queueText
    && await page.evaluate(() => queueFixture.loadedPath()) === loaded);
}

async function checkPanelBounds(name) {
  const actual = await queue.boundingBox(), middle = await page.locator(".task-summary-panel").boundingBox();
  const right = await page.locator(".task-results-panel").boundingBox();
  check(name, Math.abs(actual.x - middle.x) < 2 && Math.abs(actual.y - middle.y) < 2
    && Math.abs(actual.width - (right.x + right.width - middle.x)) < 2
    && Math.abs(actual.height - middle.height) < 2);
}
async function drop() {
  const count = await rows.count();
  await page.locator("#listTask .task-status-label").first().dragTo(list);
  await page.waitForFunction(expected => document.querySelectorAll(".task-launch-row").length === expected, count + 1);
  await page.waitForFunction(() => !document.querySelector(".task-launch-remove").disabled);
}
try {
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__task-queue`);
  await page.waitForFunction(() => window.queueFixture?.ready);
  const access = page.locator(".task-access-dialog");
  await access.getByRole("button", { name: "Выбрать диск с проектами", exact: true }).click();
  await access.getByRole("button", { name: "Продолжить", exact: true }).click();
  await page.locator("#projectCatalog").selectOption("clark.projects");
  await page.locator("#listProject").selectOption("Проект 1");
  await page.getByRole("button", { name: "Формирование списка заданий и запуск приложений", exact: true }).click();
  await queue.waitFor();
  await checkPanelBounds("expanded queue matches both right panels");
  check("only minimize and close window actions remain", await queue.getByRole("button", { name: /На весь экран|На всю высоту|Восстановить размер/ }).count() === 0
    && await queue.evaluate(element => getComputedStyle(element).resize) === "none");
  check("compact dark heading with yellow text", await queue.locator(".floating-window-title").textContent()
    === "Список заданий для расчета: сформируйте перетаскиванием из списков в проектах и запустите расчет"
    && await queue.locator(".floating-window-titlebar").evaluate(el => {
      const style = getComputedStyle(el);
      return style.backgroundColor === "rgb(41, 49, 58)" && style.color === "rgb(255, 223, 85)"
        && Math.abs(el.getBoundingClientRect().height - 39) < 1;
    }));
  check("removed controls and counts are absent", await queue.locator(".task-launch-metadata,.task-launch-toolbar,.task-launch-counts").count() === 0);
  check("empty queue cannot launch", await rows.count() === 0 && await start.isDisabled());
  check("copy is disabled for an empty queue and placed immediately before refresh",
    await copy.isDisabled() && await copy.evaluate(button => button.nextElementSibling?.classList.contains("task-launch-refresh")));
  await drop(); await page.waitForFunction(() => ![...document.querySelectorAll(".task-launch-start")][0].disabled);
  check("drop adds the full catalog/project/task path", await rows.first().locator(".task-status-name").textContent() === "clark.projects/Проект 1/Задание");
  const mpiLabel = await queue.locator(".task-launch-mpi > span").boundingBox();
  const mpiInput = await queue.locator(".task-launch-mpi input").boundingBox();
  const mpiRow = await queue.locator(".task-launch-mpi").boundingBox();
  const execute = await start.boundingBox();
  check("compact MPI field is right aligned immediately after its label and above Execute",
    Math.abs(mpiInput.x + mpiInput.width - mpiRow.x - mpiRow.width) < 1
    && Math.abs(mpiInput.x - mpiLabel.x - mpiLabel.width) < 1 && mpiInput.width < mpiRow.width * 0.7
    && mpiRow.y + mpiRow.height <= execute.y + 1);
  check("server checkbox and three actions fit without overlapping iteration controls", await queue.evaluate(root => {
    const modes = root.querySelector(".task-launch-modes");
    const submit = root.querySelector(".iteration-control-submit").getBoundingClientRect();
    return modes.querySelector('input').type === "checkbox" && modes.querySelectorAll('input[type="radio"]').length === 3 &&
      [...modes.querySelectorAll("label")].every(label =>
      label.getBoundingClientRect().left + label.scrollWidth < submit.left);
  }));
  await page.locator("#listTask .task-status-label").first().dragTo(list);
  await page.waitForTimeout(200);
  check("repeated drop keeps a single task", await rows.count() === 1);
  await page.evaluate(() => queueFixture.otherStatuses("clark.projects/Проект 1/Задание"));
  await page.evaluate(() => queueFixture.completed("clark.projects/Проект 1/Задание", true));
  await refresh.click();
  await page.waitForFunction(() => document.querySelectorAll(".task-launch-solution [role=img]").length === 1);
  check("refresh shows only the completed calculation checkmark", await rows.getByRole("img", { name: "Решение получено", exact: true }).count() === 1
    && await queue.locator(".task-status-2d,.task-status-movie,.task-status-comparison,.task-status-missing").count() === 0);
  await page.evaluate(() => queueFixture.completed("clark.projects/Проект 1/Задание", false));
  await refresh.click();
  await page.waitForFunction(() => document.querySelectorAll(".task-launch-solution [role=img]").length === 0);
  check("refresh removes a checkmark when the completed calculation disappears", await rows.getByRole("img").count() === 0);
  await page.locator("#listProject").selectOption("Проект 2"); await drop();
  await page.locator("#projectCatalog").selectOption("CLARK.Tests");
  await page.locator("#listProject").selectOption("Проект 1"); await drop();
  const expectedPaths = ["clark.projects/Проект 1/Задание", "clark.projects/Проект 2/Задание", "CLARK.Tests/Проект 1/Задание"];
  check("catalog and project changes retain the formed queue", JSON.stringify(await rows.locator(".task-status-name").allTextContents())
    === JSON.stringify(expectedPaths));
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await copy.click();
  await queue.getByText("Список заданий скопирован.", { exact: true }).waitFor();
  check("clipboard contains one displayed path per line in queue order",
    await page.evaluate(() => navigator.clipboard.readText()) === expectedPaths.join("\n"));
  await page.context().clearPermissions();
  check("launcher receives portable cross-catalog paths", await page.evaluate(() => queueFixture.read("clark.tasks.txt"))
    === "Проект 1/Задание\nПроект 2/Задание\n../CLARK.Tests/Проект 1/Задание\n");
  const loadedPath = await page.evaluate(() => queueFixture.loadedPath());
  for (const [index, catalog, project] of [[0, "clark.projects", "Проект 1"], [1, "clark.projects", "Проект 2"], [2, "CLARK.Tests", "Проект 1"]]) {
    await rows.nth(index).locator(".task-status-name").dblclick();
    await page.waitForFunction(({ catalog, project }) => document.querySelector("#projectCatalog").value === catalog
      && document.querySelector("#listProject").value === project && Boolean(document.querySelector("#listTask .selected")), { catalog, project });
    check(`double click selects ${catalog}/${project}/Задание`, (await page.locator("#listTask .selected .task-status-label").textContent()).trim() === "Задание");
    await page.waitForFunction(() => !document.querySelector(".task-launch-remove").disabled);
    await page.waitForFunction(() => !document.querySelector(".task-launch-start").disabled);
    check(`launch remains available after navigating to ${catalog}/${project}`, await start.isEnabled());
  }
  check("queue navigation preserves the loaded editor model", await page.evaluate(() => queueFixture.loadedPath()) === loadedPath);
  await page.evaluate(() => queueFixture.setDirty("CLARK.Tests/Проект 2/Задание"));
  await openViewerPeer();
  await checkQueueNavigation("clark.projects", "Проект 2");
  const title = queue.locator(".floating-window-titlebar");
  let bounds = await title.boundingBox();
  await page.mouse.move(bounds.x + 70, bounds.y + bounds.height / 2); await page.mouse.down();
  await page.mouse.move(bounds.x - 80, bounds.y - 35, { steps: 5 }); await page.mouse.up();
  await checkPanelBounds("expanded queue cannot be moved away from its panels");
  await queue.getByRole("button", { name: "Свернуть окно", exact: true }).click();
  check("minimized queue is a compact movable titlebar", await queue.evaluate(element => element.classList.contains("is-minimized"))
    && (await queue.boundingBox()).width === 400 && (await queue.boundingBox()).height < 80);
  check("copy and refresh are hidden while the queue is minimized", await copy.isHidden() && await refresh.isHidden());
  await checkQueueNavigation("CLARK.Tests", "Проект 1");
  bounds = await title.boundingBox();
  await page.mouse.move(bounds.x + 60, bounds.y + bounds.height / 2); await page.mouse.down();
  await page.mouse.move(100, 180, { steps: 5 }); await page.mouse.up();
  check("minimized window moves over the left panel", (await queue.boundingBox()).x < 150);
  await queue.getByRole("button", { name: "Развернуть окно", exact: true }).click();
  check("copy and refresh return when the queue is restored", await copy.isVisible() && await refresh.isVisible());
  await checkPanelBounds("restore returns to the panels after moving the minimized window");
  await page.setViewportSize({ width: viewport.width + 100, height: viewport.height + 60 });
  await page.waitForTimeout(150);
  await checkPanelBounds("expanded bounds follow browser resizing");
  await page.setViewportSize(viewport); await page.waitForTimeout(150);
  await page.evaluate(() => queueFixture.setDirty("CLARK.Tests/Проект 1/Задание"));
  await page.waitForFunction(() => document.querySelector(".task-launch-save-prompt")
    && document.querySelector(".task-launch-start").disabled);
  check("dirty queued task from another catalog blocks launching", await start.isDisabled());
  await page.evaluate(() => queueFixture.setDirty(null));
  await rows.nth(1).getByRole("button").click();
  await page.waitForFunction(() => document.querySelectorAll(".task-launch-row").length === 2);
  check("cross removes only its own row", (await rows.locator(".task-status-name").allTextContents()).join("|")
    === "clark.projects/Проект 1/Задание|CLARK.Tests/Проект 1/Задание");
  await page.waitForFunction(() => !document.querySelector(".task-launch-start").disabled);
  await start.click();
  check("launch freezes editing until acceptance", await rows.first().getByRole("button").isDisabled());
  for (const control of [browse, refreshProjects, refreshTasks, showInViewer]) assert.ok(await control.isDisabled());
  await assert.rejects(() => selectInEditor("clark.projects", "Проект 2"), /Editor занят/u);
  await page.evaluate(() => queueFixture.ack());
  await page.waitForFunction(() => !document.querySelector(".task-launch-remove").disabled);
  check("native acceptance restores ordinary controls", await rows.count() === 2 && await start.isEnabled());
  for (const control of [browse, refreshProjects, refreshTasks, showInViewer]) await control.click({ trial: true });
  if (process.env.QUEUE_SCREENSHOT) await page.screenshot({ path: process.env.QUEUE_SCREENSHOT });
  await queue.getByRole("button", { name: "Закрыть окно", exact: true }).click();
  await page.getByRole("button", { name: "Формирование списка заданий и запуск приложений", exact: true }).click();
  check("closing and reopening retains the same queue", await rows.count() === 2);
  const markedWorkspace = await page.evaluate(async () => {
    const { writeTextFile } = await import("/src/services/taskListFile.js");
    const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("task-queue-test");
    const root = await disk.getDirectoryHandle("CLARK.Tests");
    const marker = JSON.parse(await queueFixture.read("clark.workspace.json", root.name));
    await writeTextFile(root, "clark.workspace.json", JSON.stringify({
      ...marker, fileZonesVersion: 1, savedInputVersion: 1, inputZonesVersion: 1, projectInputsVersion: 1,
    }));
    await writeTextFile(root, "clark.file-zones.json", JSON.stringify({
      version: 1, workspaceId: marker.workspaceId, requestId: crypto.randomUUID(), checkedAt: new Date().toISOString(),
      blocked: ["Проект 1/Задание"], unknown: [], inputBlocked: ["Проект 1/Задание"], inputUnknown: [],
    }));
    return marker.workspaceId;
  });
  await page.reload(); await page.waitForFunction(() => window.queueFixture?.ready);
  await access.getByRole("button", { name: "Выбрать диск с проектами", exact: true }).click();
  await access.getByRole("button", { name: "Продолжить", exact: true }).click();
  await page.locator("#projectCatalog").selectOption("CLARK.Tests");
  await page.getByRole("button", { name: "Формирование списка заданий и запуск приложений", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".task-launch-row").length === 2);
  check("F5 restores the formed queue even while another catalog is selected", (await rows.locator(".task-status-name").allTextContents()).join("|")
    === "clark.projects/Проект 1/Задание|CLARK.Tests/Проект 1/Задание");
  await checkPanelBounds("reopening after F5 uses only the panel-sized expanded state");
  await page.locator("#listProject").selectOption("Проект 1");
  const projectRed = page.locator("#listTask .task-status-row.is-zone-blocked .task-status-label");
  const queueRed = queue.locator(".task-launch-row.is-zone-blocked .task-status-name");
  await projectRed.waitFor();
  await queueRed.waitFor();
  check("the same Windows mark colors the correct project and queue names after F5",
    (await projectRed.textContent()).trim() === "Задание" && await queueRed.textContent() === expectedPaths[2]
    && await queueRed.evaluate(label => getComputedStyle(label).color === "rgb(255, 113, 120)")
    && await projectRed.evaluate(label => ["rgb(255, 113, 120)", "rgb(255, 164, 164)"].includes(getComputedStyle(label).color)));
  await page.evaluate(async id => {
    const { publishInputZone } = await import("/src/services/taskFileZones.js");
    publishInputZone(id, "Проект 1/Задание", "clear");
  }, markedWorkspace);
  await projectRed.waitFor({ state: "detached" });
  await queueRed.waitFor({ state: "detached" });
  check("verified removal clears both names without reopening either list",
    await rows.count() === 2 && await page.locator("#listTask .task-status-label").count() > 0);

  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  const calls = [];
  cdp.on("Page.frameRequestedNavigation", ({ url }) => { if (url.startsWith("clark:")) calls.push(url); });
  const queueBefore = await page.evaluate(() => queueFixture.read("clark.tasks.txt"));
  await refresh.click();
  await refreshProjects.click();
  await addDirectory(["CLARK.Tests", "Проект 1"], "После открытия");
  check("other refresh controls do not start a project unblock", calls.length === 0);
  async function refreshProject(partial, switchProject = false) {
    const [[navigation]] = await Promise.all([
      once(cdp, "Page.frameRequestedNavigation", { signal: AbortSignal.timeout(15000) }),
      refreshTasks.click(),
    ]);
    const uri = new URL(navigation.url);
    assert.equal(uri.protocol, "clark:");
    assert.equal(uri.host, "project-inputs");
    assert.deepEqual([...uri.searchParams.keys()].sort(), ["request", "workspace"]);
    assert.equal(uri.searchParams.get("workspace"), markedWorkspace);
    assert.ok(await refreshTasks.isDisabled());
    const requestId = uri.searchParams.get("request");
    const file = `clark.project-inputs-${requestId}`;
    const proof = await page.evaluate(async file => JSON.parse(await queueFixture.read(file + ".json", "CLARK.Tests")), file);
    assert.equal(proof.schemaVersion, 1);
    assert.deepEqual(proof.tasks.slice().sort(), ["Добавленное задание", "Задание", "После открытия"]);
    assert.equal(proof.projectName, "Проект 1");
    assert.equal(proof.workspaceId, markedWorkspace);
    assert.equal(proof.requestId, requestId);
    if (switchProject) await page.locator("#listProject").selectOption("Проект 2");
    await page.evaluate(async ({ file, proof, partial }) => {
      const { writeTextFile } = await import("/src/services/taskListFile.js");
      const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("task-queue-test");
      const root = await disk.getDirectoryHandle("CLARK.Tests");
      await writeTextFile(root, file + ".result.json", JSON.stringify({
        schemaVersion: 1, workspaceId: proof.workspaceId, requestId: proof.requestId, projectName: proof.projectName,
        state: "completed", message: "", clearedCount: partial ? 7 : 2, errorCount: partial ? 2 : 0,
        inputBlocked: partial ? ["Проект 1/Задание"] : [], inputUnknown: partial ? ["Проект 1/После открытия"] : [],
      }));
    }, { file, proof, partial });
  }
  await refreshProject(true);
  await page.locator(".task-project-notice").filter({ hasText: /Заданий в списке — 3.*Снято меток — 7.*Ошибок — 2/u }).waitFor();
  await projectRed.waitFor();
  await queueRed.waitFor();
  check("project refresh includes new tasks and reports partial failures in the right catalog",
    await queueRed.textContent() === expectedPaths[2] && (await projectRed.textContent()).trim() === "Задание"
    && (await page.locator("#listTask .is-zone-unknown .task-status-label").textContent()).trim() === "После открытия");
  await refreshProject(false);
  await page.locator(".task-project-notice").filter({ hasText: /Снято меток — 2.*Ошибок — 0/u }).waitFor();
  await projectRed.waitFor({ state: "detached" });
  await queueRed.waitFor({ state: "detached" });
  check("each explicit refresh uses one request and clears both lists without changing the queue",
    calls.length === 2 && new Set(calls).size === 2 && await page.locator("#listTask .is-zone-unknown").count() === 0
    && await rows.count() === 2 && await page.evaluate(() => queueFixture.read("clark.tasks.txt")) === queueBefore);
  await refreshProject(true, true);
  await queueRed.waitFor();
  await page.locator('#listTask .task-status-label').first().waitFor();
  await page.locator('button[aria-label="Обновить список заданий"]:enabled').waitFor();
  check("late reply updates the original queue entry without marking another project or displaying its summary",
    calls.length === 3 && await queueRed.textContent() === expectedPaths[2] && await projectRed.count() === 0
    && await page.locator("#listProject").inputValue() === "Проект 2" && await page.locator(".task-list-group .task-project-notice").count() === 0);
  await cdp.detach();
  check("no browser errors", errors.length === 0);
  console.log(`Task queue browser PASS: ${checks} checks`);
} finally { await browser.close(); await server.close(); }
