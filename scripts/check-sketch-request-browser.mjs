// Real App/OPFS; the OS picker is controlled. No model service is invoked.
import { chooseProjectDisk } from "./browser-project-access.mjs";
import { createServer } from "vite";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = path.resolve(process.env.CHECK_OUTPUT ?? "/tmp/clark-sketch-browser");
await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(tmpdir(), "clark-sketch-browser-"));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const server = await createServer({ root, cacheDir: path.join(out, 'vite-cache'), base: "/clark-editor/", server: { host: "127.0.0.1", port: 0 },
  plugins: [{ name: "sketch-fixture-route", configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (!req.url?.split("?")[0].endsWith("/__sketch-fixture")) return next();
      res.setHeader("Content-Type", "text/html");
      res.end(await server.transformIndexHtml(req.url, '<html><body><div id="root"></div><script type="module" src="/test/browser/taskOperations.fixture.jsx"></script></body></html>'));
    });
  } }],
});
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true,
  viewport: { width: 1440, height: 900 }, acceptDownloads: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = browser.pages()[0];
page.setDefaultTimeout(15000);
const errors = [], checks = [], modelRequests = [];
page.on("pageerror", error => errors.push(error.message));
page.on("request", req => { if (/chatgpt\.com|api\.openai\.com/u.test(req.url())) modelRequests.push(req.url()); });
const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log("PASS", name); };
const button = name => page.getByRole("button", { name, exact: true });
const dialog = page.locator('dialog[aria-labelledby="geometry-preparation-title"]');
const examplesButton = dialog.getByRole("button", { name: "примеры", exact: true });
const examplesDialog = page.getByRole("dialog", { name: "Примеры", exact: true });
const exampleSelect = examplesDialog.getByRole("combobox", { name: "Пример", exact: true });
const applyExample = () => examplesDialog.getByRole("button", { name: "Применить", exact: true }).click();
const workflow = dialog.getByRole("region", { name: "Порядок работы с ИИ", exact: true });
const chatTable = workflow.getByRole("table");
const removedFollowUp = "После первой выдачи объяснить";
const repeatabilityNote = "Повторный запрос может дать другую геометрию. Даже у одной модели при тех же исходниках могут различаться число крупных ШГ, положение их границ и внутреннее разбиение";

async function checkSmallText(nodes) {
  const sizes = await nodes.evaluateAll(items => items.map(node => getComputedStyle(node).fontSize));
  assert.ok(sizes.length > 0 && sizes.every(size => Math.abs(parseFloat(size) - 8 * 96 / 72) < 0.01));
}
async function checkHints(panel, name) {
  const missing = await panel.locator("button, a[href], input, select, textarea, summary").evaluateAll(nodes =>
    nodes.filter(el => el.getClientRects().length && !el.title.trim()).map(el => el.id || el.textContent.trim() || el.tagName));
  assert.deepEqual(missing, [], name);
  check(name, true);
}
async function checkEmptyRequest(label) {
  const picker = dialog.getByLabel(label, { exact: true });
  const sketch = label === "Файлы эскизов";
  await checkHints(dialog, label + " — visible controls explain their purpose");
  check(label + " — a new request has no title, attachments or prepared ZIP",
    await picker.evaluate(input => input.files.length === 0 && input.value === "")
    && await dialog.getByLabel("Название запроса", { exact: true }).inputValue() === ""
    && await prepare.isDisabled() && await dialog.locator(".sketch-request-result").count() === 0);
  const instructions = await dialog.getByLabel("Инструкции пользователя по задаче", { exact: true }).inputValue();
  check(label + " — the fresh form contains the general instructions for its mode",
    instructions.includes(sketch ? "приложенные изображения" : "меткам и связности сетки")
    && !instructions.includes("μr=500"));
  const thumbnailRow = dialog.getByRole("group", { name: "Миниатюры эскизов" });
  if (sketch) {
    check("the initial sketch row has its centered hint and no thumbnail",
      await thumbnailRow.getByText("место для загруженных эскизов", { exact: true }).isVisible()
      && await thumbnailRow.locator("img").count() === 0);
  } else {
    check("the empty mesh input accepts one .msh file", await picker.evaluate(input => input.accept === ".msh" && !input.multiple)
      && await thumbnailRow.count() === 0);
  }
}
async function checkRequestHeight(label) {
  const heights = [];
  for (const height of [600, 900, 1200]) {
    await page.setViewportSize({ width: 1440, height });
    const layout = await dialog.evaluate(el => {
      const panel = el.getBoundingClientRect();
      const content = el.querySelector(".sketch-request-content").getBoundingClientRect();
      const footer = el.querySelector("footer").getBoundingClientRect();
      const text = el.querySelector("textarea").getBoundingClientRect();
      return { top: panel.top, bottom: panel.bottom, footer: footer.bottom, text: text.height,
        visibleText: Math.min(footer.top, text.bottom) - Math.max(content.top, text.top) };
    });
    check(label + " — the panel uses the full viewport height and its buttons stay visible at " + height,
      Math.abs(layout.top) <= 1 && Math.abs(layout.bottom - height) <= 1 && Math.abs(layout.footer - height) <= 2);
    assert.ok(layout.visibleText >= 70, "the instruction field is visible on opening, including at the minimum height");
    heights.push(layout.text);
  }
  check(label + " — extra height is allocated to the instruction field", Math.abs(heights[2] - heights[1] - 300) <= 1);
  await page.setViewportSize({ width: 1440, height: 900 });
}
async function applyFirstExample() {
  await examplesButton.click();
  assert.equal(await exampleSelect.inputValue(), "-1");
  await exampleSelect.selectOption("0");
  await applyExample();
}
async function checkFieldLayout(label) {
  for (const [width, height] of [[1100, 600], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    check(label + " — title and file picker occupy equal columns with aligned labels at " + width,
      await dialog.locator(".geometry-request-fields").evaluate(fields => {
        const bounds = selector => fields.querySelector(selector).getBoundingClientRect();
        const name = bounds("#geometry-request-title"), file = bounds("#geometry-source-files");
        const nameLabel = bounds('label[for="geometry-request-title"]'), fileLabel = bounds('label[for="geometry-source-files"]');
        const examples = bounds(".geometry-examples-trigger");
        return Math.abs(name.width - file.width) <= 1 && Math.abs(name.top - file.top) <= 1 && file.left > name.right
          && Math.abs(nameLabel.top - fileLabel.top) <= 1 && examples.left >= nameLabel.right && examples.right <= name.right
          && Math.abs(name.width * 2 + parseFloat(getComputedStyle(fields).columnGap) - fields.clientWidth) <= 1;
      }));
  }
}
async function checkChatTable(packageName, source) {
  assert.deepEqual(await chatTable.getByRole("columnheader").allTextContents(), ["Что приложить", "Что написать в чате (минимум)"]);
  const rows = chatTable.locator("tbody tr");
  assert.equal(await rows.count(), 2);
  const context = rows.nth(0).getByRole("cell");
  const task = rows.nth(1).getByRole("cell");
  const contextLink = context.first().getByRole("link", { name: "Общий контекст CLARK", exact: true });
  assert.equal(await contextLink.getAttribute("href"), "/clark-editor/geometry/01_CLARK_Context.zip");
  assert.match(await context.first().innerText(), /Один раз для нового чата/);
  assert.equal(await context.last().innerText(), "Открой START.txt в приложенном архиве CLARK и выполни его инструкцию.");
  assert.equal(await task.first().innerText(), packageName + "\nВ том же чате");
  assert.equal(await task.last().innerText(), "Выполни задание из REQUEST.md по приложенным файлам, используя общий контекст CLARK.");
  const note = workflow.getByRole("note");
  assert.equal((await note.innerText()).trim(), repeatabilityNote);
  check(packageName + " — both attachments have the corresponding chat prompts and a static note below",
    await note.isVisible() && await note.evaluate(el => el.previousElementSibling?.tagName === "TABLE"));
  const supportingText = workflow.locator(":scope > p, code");
  const styles = await supportingText.evaluateAll(nodes => nodes.map(node => {
    const { color, fontWeight } = getComputedStyle(node);
    return { color, fontWeight };
  }));
  const promptColor = await task.last().evaluate(node => getComputedStyle(node).color);
  await checkSmallText(dialog.locator("small, small code, .geometry-chat-workflow > p, .geometry-chat-workflow code, a, .geometry-examples-trigger, figcaption"));
  check(packageName + " — notes and auxiliary text are 8pt, and chat commands retain their own emphasis",
    styles.length === 4 && styles.every(style => style.color === styles[0].color && style.fontWeight === "400")
    && styles[0].color !== promptColor);
  check(packageName + " — the main panel has no example list or source and reference download links",
    await dialog.getByRole("combobox").count() === 0 && await dialog.getByRole("link", { name: source }).count() === 0
    && await dialog.locator(".geometry-example-reference").count() === 0);
  check(packageName + " — the native file field shows the loaded example", await dialog.locator("#geometry-source-files").evaluate(input => input.files[0]?.name) === source);
  await checkFieldLayout(packageName);
  await examplesButton.click();
  assert.equal(await exampleSelect.inputValue(), "0");
  const reference = examplesDialog.locator(".geometry-example-reference");
  assert.equal(await reference.getByRole("link").getAttribute("href"), "/clark-editor/geometry/frame-reference.zip");
  assert.match(await reference.innerText(), /ChatGPT Pro с моделью GPT-6\.x Sol/);
  const attribution = await reference.locator("span").evaluate(node => [getComputedStyle(node).color, getComputedStyle(node).fontWeight]);
  assert.deepEqual(attribution, [styles[0].color, "400"]);
  await checkSmallText(examplesDialog.locator("a, .geometry-example-attribution"));
  const download = page.waitForEvent("download");
  await examplesDialog.getByRole("link", { name: source, exact: true }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), source);
  const downloaded = await readFile(await file.path());
  check(packageName + " — the modal identifies the reference and downloads the selected example source",
    downloaded.equals(await readFile(path.join(root, "public/geometry", source))));
  await examplesDialog.getByRole("button", {name:"Закрыть", exact:true}).click();
  check(packageName + " — closing examples returns focus to the main form", await examplesButton.evaluate(node => node === document.activeElement));
}
const aiSection = page.locator(".side-panel details").filter({ hasText: "Подготовка геометрии" });
const command = aiSection.getByRole("button", { name: "Запрос к ИИ по эскизу…", exact: true });
const directAction = aiSection.getByRole("button", {name:"Прямой импорт геометрии…", exact:true});
const buildTask = dialog.getByRole("button", {name:"Построить задание", exact:true});
const downloadTask = dialog.getByRole("button", {name:"Скачать задание ZIP", exact:true});
const saveTask = dialog.getByRole("button", {name:"Сохранить в проект", exact:true});
const prepare = dialog.getByRole("button", { name: "Подготовить ZIP", exact: true });
const close = () => dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
const open = async (action = command) => {
  if (!(await button("Закрыть дополнительные функции").isVisible())) await button("Открыть дополнительные функции").click();
  if (!(await aiSection.evaluate(section => section.open))) await aiSection.locator("summary").click();
  await action.click();
};
const snapshot = () => page.evaluate(() => taskFixture.snapshot());
const diskFiles = () => page.evaluate(async () => {
  async function entries(dir, prefix = "") {
    const result = [];
    for await (const [name, handle] of dir) {
      const path = prefix + name;
      if (handle.kind === "directory") { result.push([path + "/"]); result.push(...await entries(handle, path + "/")); }
      else {
        const data = await (await handle.getFile()).arrayBuffer();
        const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].join(",");
        result.push([path, hash]);
      }
    }
    return result.sort((a, b) => a[0].localeCompare(b[0]));
  }
  return entries(await navigator.storage.getDirectory());
});
const addImage = buffer => dialog.locator('input[type="file"]').setInputFiles({ name: "Эскиз.png", mimeType: "image/png", buffer });
async function checkPickerCancel(mode) {
  const state = () => dialog.evaluate(el => ({
    open: el.open, example: el.querySelector("select")?.value,
    title: el.querySelector("input:not([type=file])").value,
    instructions: el.querySelector("textarea")?.value,
    sources: [...el.querySelector("input[type=file]").files].map(file => file.name),
    captions: [...el.querySelectorAll("figcaption")].map(node => node.textContent),
    previews: [...el.querySelectorAll("figure img")].map(img => img.src),
    ready: !el.querySelector("footer button:nth-of-type(2)").disabled,
  }));
  const before = await state();
  const picker = dialog.locator("input[type=file]");
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Page.setInterceptFileChooserDialog", { enabled: true, cancel: true });
    await picker.evaluate(input => {
      window.geometryPickerCancelled = false;
      input.addEventListener("cancel", event => {
        window.geometryPickerCancelled = event.isTrusted && event.bubbles;
      }, { once: true });
    });
    await picker.click();
    await page.waitForFunction(() => window.geometryPickerCancelled);
    assert.deepEqual(await state(), before);
    check("cancelling the browser file picker preserves the open " + mode + " form and prepared ZIP", before.open && before.ready);
  } finally {
    await session.send("Page.setInterceptFileChooserDialog", { enabled: false });
    await session.detach();
  }
}
async function downloadZip(filename, label = "Скачать пакет ZIP") {
  const pending = page.waitForEvent("download"); await dialog.getByRole("button", { name: label, exact: true }).click();
  const result = await pending; await result.saveAs(path.join(out, filename)); return result;
}
const readyZip = () => page.waitForFunction(() => [...document.querySelectorAll('.sketch-request-dialog footer button')]
  .some(button => button.textContent === 'Скачать пакет ZIP' && !button.disabled));
function zipEntries(bytes) {
  const entries = new Map();
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, 'expected ZIP/STORE');
    const size = bytes.readUInt32LE(offset + 18), nameSize = bytes.readUInt16LE(offset + 26), extraSize = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameSize).toString('utf8');
    const start = offset + 30 + nameSize + extraSize;
    entries.set(name, bytes.subarray(start, start + size));
    offset = start + size;
  }
  return entries;
}
async function requestFromZip(filename) {
  const download = await downloadZip(filename.replace(/\.md$/i, ".zip"));
  const entries = zipEntries(await readFile(await download.path()));
  assert(entries.has("REQUEST.md"), "REQUEST.md missing from downloaded ZIP");
  const text = entries.get("REQUEST.md").toString("utf8");
  await writeFile(path.join(out, filename), text);
  return text;
}
try {
  await page.goto(base + "/clark-editor/__sketch-fixture");
  await page.waitForFunction(() => window.taskFixture?.ready);
  await page.locator(".task-access-dialog").getByRole("button", { name: "Закрыть", exact: true }).click();
  await button("Быстрый старт").click();
  const help = page.getByRole("dialog", {name:"Общая информация"});
  const lead = help.locator(".general-information-context");
  assert.deepEqual(await lead.locator(":scope > p").allTextContents(), [
    "Для упрощения работы с редактором и решателем при формировании исходных данных и анализе результатов скачайте ИИ-контекст в одном из двух вариантов:",
    "Загрузите архив в доступную ИИ модель уровня GPT 5.5 и выше и отправьте вместе с первым сообщением.",
  ]);
  check("Quick start lists both context variants in the frame before the installation section",
    await lead.evaluate(block => block.nextElementSibling.querySelector("h3").textContent.startsWith("1. Установка примеров")
      && parseFloat(getComputedStyle(block).borderTopWidth) > 0
      && [...block.parentElement.querySelectorAll("p, li")].every(el => getComputedStyle(el).textAlign === "justify")));
  const contextOptions = [
    ["Основной вариант", "01_CLARK_Context.zip", "Открой START.txt в приложенном архиве CLARK и выполни его инструкцию."],
    ["Альтернативный вариант", "01_CLARK_Context_alt.zip", "Прочитай 01_CLARK_START.txt и выполни раздел „Начало работы“."],
  ];
  const variantRows = lead.locator("ol > li");
  const copyLabel = "Скопировать первое сообщение для чата";
  assert.equal(await variantRows.count(), contextOptions.length);
  assert.match(await variantRows.nth(1).innerText(), /использовать для чатов, принимающих только набор файлов/);
  assert.match(await variantRows.nth(1).getByRole("link").getAttribute("title"), /Распакуйте ZIP и прикрепите девять файлов/);
  await browser.grantPermissions(["clipboard-read", "clipboard-write"], {origin: base});
  for (const [index, [label, archive, message]] of contextOptions.entries()) {
    const row = variantRows.nth(index);
    const link = row.getByRole("link", {name: label, exact: true});
    const copy = row.getByRole("button", {name: copyLabel, exact: true});
    assert.equal(await link.getAttribute("href"), "/clark-editor/geometry/" + archive);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    assert.equal(download.suggestedFilename(), archive);
    assert.deepEqual(await readFile(await download.path()), await readFile(path.join(root, "public/geometry", archive)));
    await link.focus();
    await page.keyboard.press("Tab");
    assert(await copy.evaluate(button => button === document.activeElement));
    if (index === 0) await copy.click();
    else await copy.press("Enter");
    await lead.getByRole("status").filter({hasText: "Первое сообщение скопировано."}).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), message);
    check(label + " downloads its ZIP and copies its own exact message", true);
  }
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, "writeText", {
    configurable: true,
    value: async () => { throw new DOMException("Clipboard access denied", "NotAllowedError"); },
  }));
  for (const [index, [, , message]] of contextOptions.entries()) {
    await variantRows.nth(index).getByRole("button", {name: copyLabel}).click();
    const manual = lead.getByRole("textbox", {name: "Первое сообщение для ручного копирования"});
    await manual.waitFor();
    assert.equal(await manual.inputValue(), message);
    assert(await manual.evaluate(field => field === document.activeElement && field.readOnly &&
      field.selectionStart === 0 && field.selectionEnd === field.value.length));
    await page.keyboard.press("Control+c");
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), message);
  }
  await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
  await browser.clearPermissions();
  check("Blocked clipboard writes leave the selected message ready for manual copying in either row", true);
  await help.getByRole("button", {name:"Закрыть", exact:true}).click();
  await button("Открыть дополнительные функции").click();
  check("AI requests section starts collapsed with the sketch command hidden", !(await aiSection.evaluate(section => section.open)) && !(await command.isVisible()));
  await aiSection.locator("summary").press("Enter");
  check("ZIP command is available without disk, project or task", await command.isEnabled());
  const emptyBefore = await snapshot();
  const filesBefore = await diskFiles();
  await page.evaluate(() => {
    window.sketchOriginalPicker = window.showDirectoryPicker;
    window.showDirectoryPicker = () => { throw new Error("Sketch must not request a project directory"); };
  });
  const png = Buffer.from(await page.evaluate(() => {
    const c = document.createElement("canvas"); c.width = 200; c.height = 120;
    const ctx = c.getContext("2d"); ctx.fillStyle = "white"; ctx.fillRect(0, 0, 200, 120);
    ctx.strokeStyle = "black"; ctx.strokeRect(20, 20, 160, 80);
    return c.toDataURL("image/png").split(",")[1];
  }), "base64");
  await command.click(); await dialog.waitFor({ state: "visible" });
  const condition = dialog.getByLabel("Инструкции пользователя по задаче", { exact: true });
  await checkEmptyRequest("Файлы эскизов");
  await checkRequestHeight("sketch");
  await applyFirstExample();
  await page.waitForFunction(() => document.querySelector(".sketch-request-dialog textarea")?.value.includes("μr=500"));
  const defaultCondition = await condition.inputValue();
  await checkChatTable("Подготовленный пакет эскиза", "frame.svg");
  check("workflow retains the steps for preparing the package and unpacking the result",
    (await workflow.innerText()).includes("Скачать пакет ZIP") && (await workflow.innerText()).toLowerCase().includes("распакуйте"));
  check("the editable field identifies its file",
    await condition.getAttribute("aria-describedby") === "geometry-instruction-file"
    && await dialog.locator("#geometry-instruction-file code").innerText() === "REQUEST.md");
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    check("table and cell text fit without horizontal scrolling at " + width + "px", await chatTable.evaluate(table => {
      const bounds = table.getBoundingClientRect();
      const content = table.closest(".sketch-request-content");
      return bounds.left >= 0 && bounds.right <= innerWidth && content.scrollWidth <= content.clientWidth + 1
        && [...table.querySelectorAll("th,td")].every(cell => cell.scrollWidth <= cell.clientWidth + 1);
    }));
  }
  check("condition starts with editable content, not a placeholder", await condition.inputValue() === defaultCondition
    && !(await condition.getAttribute("placeholder")));
  check("all four actions share the bottom row and ZIP is disabled until prepared", await dialog.locator('footer button').count() === 4
    && await dialog.getByRole('button', {name:'Скачать пакет ZIP',exact:true}).isDisabled()
    && await dialog.getByRole('link',{name:'Скачать REQUEST.md отдельно',exact:true}).count() === 0);
  await prepare.click(); await readyZip();
  await checkPickerCancel("sketch prototype");
  await examplesButton.click();
  await exampleSelect.selectOption("1");
  await examplesDialog.getByRole("link", {name:"frame.png",exact:true}).waitFor();
  await page.keyboard.press("Escape");
  check("browsing another example and pressing Escape preserves the original sketch and prepared ZIP",
    !(await examplesDialog.isVisible()) && await dialog.locator("img[alt='frame.svg']").isVisible()
    && await condition.inputValue() === defaultCondition && await dialog.getByRole("button", {name:"Скачать пакет ZIP",exact:true}).isEnabled());
  await requestFromZip("REQUEST-default.md");
  const defaultRequest = await readFile(path.join(out, "REQUEST-default.md"), "utf8");
  check("unchanged example is exported as the user condition", defaultRequest.includes(defaultCondition) && defaultRequest.includes("в корень итогового ZIP"));
  check("the SVG example omits the follow-up question in the panel and REQUEST.md",
    !defaultCondition.includes(removedFollowUp) && !defaultRequest.includes(removedFollowUp));
  await condition.focus(); await condition.press("Control+End"); await condition.pressSequentially("; материал назначу позже");
  check("typing preserves the starting text", await condition.inputValue() === defaultCondition + "; материал назначу позже");
  await condition.fill("d=12 мм, использовать не более 12 шестигранников");
  await prepare.click(); await readyZip();
  await requestFromZip("REQUEST-custom-limit.md");
  const custom = (await readFile(path.join(out, "REQUEST-custom-limit.md"), "utf8")).split("## Условие пользователя")[1].split("## Эскизы")[0];
  check("edited scale and limit replace the example", custom.includes("d=12 мм, использовать не более 12 шестигранников") && !custom.includes("20"));
  await condition.fill("");
  await prepare.click(); await readyZip();
  await requestFromZip("REQUEST-empty.md");
  const empty = (await readFile(path.join(out, "REQUEST-empty.md"), "utf8")).split("## Условие пользователя")[1].split("## Эскизы")[0];
  check("cleared condition does not silently restore scale or limit", empty.includes("условие пока не задано") && !empty.includes("20"));
  await condition.fill("d = 10 мм");
  await prepare.click(); await readyZip();
  await downloadZip("request-d-only.zip");
  await requestFromZip("REQUEST-d-only.md");
  const minimal = await readFile(path.join(out, "REQUEST-d-only.md"), "utf8");
  check("sketch and d alone produce a request with layout and trial-dimension rules", minimal.includes("d = 10 мм")
    && minimal.includes("SKETCH-LAYOUT-01") && minimal.includes("ПРОБНЫЕ"));
  check("ZIP preparation creates no task and changes no files or model", JSON.stringify(await snapshot()) === JSON.stringify(emptyBefore)
    && JSON.stringify(await diskFiles()) === JSON.stringify(filesBefore));
  await close();
  await open(directAction);
  await applyFirstExample();
  await buildTask.click();
  await dialog.locator(".sketch-request-result").waitFor();
  check("without a project the ZIP is available and direct saving explains how to select a project",
    await downloadTask.isEnabled() && await saveTask.isDisabled()
    && (await saveTask.getAttribute("title")).includes("выберите локальный проект"));
  await close();
  await page.evaluate(() => { window.showDirectoryPicker = window.sketchOriginalPicker; });
  if (await button("Закрыть дополнительные функции").isVisible()) await button("Закрыть дополнительные функции").click();
  await chooseProjectDisk(page);
  await page.locator("#listProject").selectOption("Project");
  await page.locator("#listTask .listTask-item").filter({ has: page.locator(".task-status-label", { hasText: /^(?:▶\s*)?Original$/ }) }).click();
  await button("Загрузить для редактирования").click();
  await page.waitForFunction(() => taskFixture.snapshot().model.general);
  await page.evaluate(() => taskFixture.dirty());
  const before = await snapshot();
  await button("Выбор задания").click();
  await open(); await dialog.waitFor({ state: "visible" });
  await checkEmptyRequest("Файлы эскизов");
  const previews = dialog.getByRole("group", {name:"Миниатюры эскизов"});
  const placeholder = previews.getByText("место для загруженных эскизов", {exact:true});
  await checkSmallText(placeholder);
  check("own files starts with a centered gray placeholder in the empty thumbnail row", await placeholder.evaluate(node => {
    const row = node.parentElement.getBoundingClientRect(), text = document.createRange();
    text.selectNodeContents(node);
    const bounds = text.getBoundingClientRect();
    return row.height >= bounds.height && Math.abs(bounds.x + bounds.width / 2 - row.x - row.width / 2) < 2
      && Math.abs(bounds.y + bounds.height / 2 - row.y - row.height / 2) < 3
      && getComputedStyle(node).color === "rgb(184, 190, 197)";
  }) && await prepare.isDisabled() && await dialog.locator("#geometry-source-files").evaluate(input => input.files.length === 0));
  const title = dialog.getByLabel("Название запроса", {exact:true});
  await title.fill("Два вида");
  await condition.fill("Толщина 8 мм");
  await dialog.getByLabel("Файлы эскизов", {exact:true}).setInputFiles(["front.png", "side.png"].map(name => ({ name, mimeType: "image/png", buffer: png })));
  await previews.getByRole("img", {name:"side.png"}).waitFor();
  check("attaching the first sketches preserves the previously entered title and instructions",
    await title.inputValue() === "Два вида" && await condition.inputValue() === "Толщина 8 мм");
  assert.equal(await placeholder.count(), 0);
  await examplesButton.click();
  check("both uploaded sketches retain thumbnails and downloadable originals in the examples window",
    await exampleSelect.inputValue() === "-1" && await examplesDialog.getByRole("link").count() === 2
    && await examplesDialog.getByRole("link", {name:"side.png"}).getAttribute("download") === "side.png"
    && await previews.locator("img").count() === 2);
  await applyExample();
  assert.equal(await previews.getByRole("img").count(), 2);
  assert.deepEqual(await dialog.locator("#geometry-source-files").evaluate(input => [...input.files].map(file => file.name)), ["front.png", "side.png"]);
  await addImage(png);
  await dialog.getByLabel("Название запроса", { exact: true }).fill("Блок по наброску");
  await dialog.getByLabel("Инструкции пользователя по задаче", { exact: true }).fill("Длина 40 мм; остальные размеры уточнить.");
  await page.waitForFunction(() => document.querySelector(".sketch-request-previews img")?.naturalWidth === 200);
  check("selected image is decoded and previewed", await dialog.locator("figure").count() === 1);
  await prepare.click(); await readyZip();
  await checkPickerCancel("custom sketch");
  const zip = await downloadZip("request.zip");
  await requestFromZip("REQUEST.md");
  const request = await readFile(path.join(out, "REQUEST.md"), "utf8");
  check("downloaded ZIP contains the edited condition and refers to the separate common context", /^clark-sketch-[\w-]+\.zip$/u.test(zip.suggestedFilename())
    && request.includes("Длина 40 мм") && request.includes("01_CLARK_Context.zip") && !request.includes('"exampleOnlyNotTask":'));
  check("selected images and loaded model remain independent", JSON.stringify(await snapshot()) === JSON.stringify(before)
    && !request.includes('"timeStep": 42'));
  check("external chat is an ordinary explicit link", await dialog.getByRole("link", { name: "ChatGPT", exact: true }).getAttribute("href") === "https://chatgpt.com/");
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("Unavailable"); } } }); });
  await dialog.getByRole("button", { name: "Скопировать инструкцию", exact: true }).click();
  check("clipboard failure offers manual copying", await dialog.getByText("Не удалось скопировать. Выделите текст инструкции ниже и скопируйте вручную.", { exact: true }).isVisible());
  for (const [width, height] of [[1100, 600], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    check(`dialog remains within viewport ${width}x${height}`, await dialog.evaluate(el => {
      const r = el.getBoundingClientRect(); return r.x >= 0 && r.y >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && el.scrollWidth <= el.clientWidth + 1;
    }));
    check(`footer actions are aligned with ZIP immediately after Prepare at ${width}px`, await dialog.locator('footer').evaluate(footer => {
      const buttons=[...footer.querySelectorAll('button')], rects=buttons.map(button=>button.getBoundingClientRect());
      return buttons.map(button=>button.textContent).join('|')==='Подготовить ZIP|Скачать пакет ZIP|Скопировать инструкцию|Закрыть'
        && rects.every(rect=>Math.abs(rect.top-rects[0].top)<1&&Math.abs(rect.bottom-rects[0].bottom)<1)
        && rects[1].left>rects[0].right && rects[2].left>rects[1].right;
    }));
    await page.screenshot({ path: path.join(out, `sketch-${width}.png`) });
  }
  await dialog.getByLabel("Инструкции пользователя по задаче", { exact: true }).fill("Исправлено: длина 50 мм.");
  check("editing the condition invalidates the previous package", await dialog.locator(".sketch-request-result").count() === 0);
  await prepare.click(); await readyZip();
  await requestFromZip("REQUEST-updated.md");
  check("rebuilt package uses the current condition", (await readFile(path.join(out, "REQUEST-updated.md"), "utf8")).includes("длина 50 мм"));
  await close(); await open();
  await checkEmptyRequest("Файлы эскизов");
  await addImage(png);
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle); let first = true;
    crypto.subtle.digest = async (...args) => { if (first) { first = false; await new Promise(resolve => { window.resumeSketchDigest = resolve; }); } return digest(...args); };
  });
  await prepare.click(); await page.waitForFunction(() => typeof window.resumeSketchDigest === "function");
  check("preparation exposes its busy state", await dialog.getByRole("button", { name: "Подготовка пакета…", exact: true }).isDisabled());
  await close(); await page.evaluate(() => window.resumeSketchDigest());
  await open(); await dialog.waitFor({ state: "visible" });
  // A new successful generation runs after the old async digest has resumed.
  await addImage(png); await prepare.click(); await readyZip();
  check("late completion after close does not prevent a fresh request", await dialog.locator(".sketch-request-result").count() === 1);
  await dialog.locator('input[type="file"]').setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  await prepare.click(); await page.waitForFunction(() => document.querySelector(".sketch-request-error")?.textContent.includes("не соответствует расширению"));
  check("incorrect image signature cannot produce a package", await dialog.locator(".sketch-request-result").count() === 0);
  await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
  check("closing keeps the loaded dirty task untouched", JSON.stringify(await snapshot()) === JSON.stringify(before));
  await open();
  await examplesButton.click(); await exampleSelect.selectOption("1"); await applyExample();
  await dialog.getByRole("img", {name:"frame.png", exact:true}).waitFor();
  const pngCondition = await condition.inputValue();
  check("PNG prototype includes matching editable drawing instructions", pngCondition.includes("frame.png") && !pngCondition.includes("SVG"));
  check("the PNG example omits the follow-up question", !pngCondition.includes(removedFollowUp));
  await prepare.click(); await readyZip(); await downloadZip("example-png.zip"); await close();

  const meshAction = aiSection.getByRole("button", {name:"Запрос к ИИ по сетке…", exact:true});
  await open(meshAction);
  await checkEmptyRequest("Файлы сетки");
  await checkRequestHeight("mesh");
  await applyFirstExample();
  await page.waitForFunction(() => document.querySelector("#geometry-source-files").files[0]?.name === "frame.msh");
  await checkChatTable("Подготовленный пакет сетки", "frame.msh");
  const meshText = dialog.getByLabel("Инструкции пользователя по задаче", {exact:true});
  const meshCondition = await meshText.inputValue();
  check("mesh example is ready with tagged frame and magnet regions", meshCondition.includes("группа 2 magnet"));
  await prepare.click(); await readyZip(); await checkPickerCancel("mesh");
  const meshRequest = await requestFromZip("example-mesh.md");
  check("mesh REQUEST.md contains the editable example without the follow-up question",
    meshRequest.includes(meshCondition) && !meshRequest.includes(removedFollowUp));
  await meshText.fill("Экструзия 20 мм");
  await dialog.locator('input[type=file]').setInputFiles(path.join(root,"public/geometry/frame.msh"));
  check("changing the mesh preserves a manually edited condition", await meshText.inputValue() === "Экструзия 20 мм");
  await prepare.click(); await readyZip();
  check("edited mesh request packages the source and new condition", (await requestFromZip("mesh-custom.md")).includes("Экструзия 20 мм"));
  await close();
  await open(meshAction);
  await checkEmptyRequest("Файлы сетки");
  await close();

  await open(directAction);
  const titleField = dialog.getByLabel("Название задания", {exact:true});
  const geometryFile = dialog.getByLabel("Файлы геометрии для импорта", {exact:true});
  check("direct import starts with a blank name and a single native file field",
    await titleField.inputValue() === "" && await buildTask.isDisabled() && await workflow.count() === 0
    && await dialog.getByRole("combobox").count() === 0
    && await geometryFile.evaluate(el => !el.files.length && !el.multiple && el.accept === ".fem,.step,.stp"));
  await checkFieldLayout("Direct import");
  await checkSmallText(examplesButton);
  const outputHelp = dialog.getByRole("note");
  check("both output actions explain saving to a project and manually extracting the same task folder",
    (await outputHelp.innerText()).includes("ZIP содержит папку с теми же исходными данными")
    && (await saveTask.getAttribute("title")).includes("без скачивания и распаковки ZIP")
    && (await downloadTask.getAttribute("title")).includes("распакуйте ZIP в каталог проекта")
    && await saveTask.getAttribute("aria-describedby") === await outputHelp.getAttribute("id")
    && await downloadTask.getAttribute("aria-describedby") === await outputHelp.getAttribute("id"));

  const directSamples = [
    ["TVV320_1.fem", "TVV320_1-reference.zip", "токи статора равны нулю", "24 ШГ"],
    ["TVV320_2.fem", "TVV320_2-reference.zip", "для режима нагрузки", "24 ШГ"],
    ["magnet.step", "magnet-reference.zip", "20 × 40 × 10 мм", "1 ШГ"],
  ];
  for (const [i, [file, zipName, explanation, count]] of directSamples.entries()) {
    await examplesButton.click();
    await exampleSelect.selectOption(String(i));
    await checkHints(examplesDialog, file + " — the example selector, links and actions have tooltips");
    const sourceLink = examplesDialog.getByRole("link", {name:file, exact:true});
    const reference = examplesDialog.getByRole("link", {name:"Скачать готовое задание CLARK (ZIP)", exact:true});
    const notes = examplesDialog.locator(".geometry-example-attribution");
    check("example shows its source, description and applicable FEM/ANS checks for " + file,
      await sourceLink.getAttribute("download") === file && (await notes.innerText()).includes(explanation)
      && await examplesDialog.getByRole("link", {name:"Исходные FEM/ANS и проверочные расчёты"}).count() === Number(file.endsWith(".fem")));
    await checkSmallText(notes);
    const inputDownload = page.waitForEvent("download");
    await sourceLink.click();
    const source = await inputDownload;
    assert((await readFile(await source.path())).equals(await readFile(path.join(root, "public/geometry", file))));
    const pendingDownload = page.waitForEvent("download");
    await reference.click();
    const exampleZip = await pendingDownload;
    assert.equal(exampleZip.suggestedFilename(), zipName);
    const expected = await readFile(await exampleZip.path());
    await applyExample();
    await page.waitForFunction(name => document.querySelector("#geometry-source-files").files[0]?.name === name, file);
    assert.equal(await titleField.inputValue(), path.parse(file).name);
    assert.equal(await dialog.getByRole("link").count(), 0);
    await buildTask.click();
    const result = dialog.locator(".sketch-request-result");
    await result.waitFor();
    check("direct import produces a native task for "+file, (await result.innerText()).includes(count));
    if (file.endsWith(".step")) await checkPickerCancel("STEP");
    const rebuilt = await downloadZip(file+".zip", "Скачать задание ZIP");
    check("the downloadable example matches the newly built task byte for byte for " + file,
      (await readFile(await rebuilt.path())).equals(expected));
  }
  await examplesButton.click();
  await exampleSelect.selectOption("0");
  await page.keyboard.press("Escape");
  check("browsing another prototype keeps the prepared STEP task and restores focus",
    await examplesButton.evaluate(el => el === document.activeElement) && await downloadTask.isEnabled()
    && await geometryFile.evaluate(el => el.files[0]?.name) === "magnet.step");
  await examplesButton.click();
  await exampleSelect.selectOption("-1");
  await applyExample();
  check("switching to own import clears the sample file and result", await buildTask.isDisabled() && await downloadTask.isDisabled());
  await titleField.fill("STEP edited");
  await geometryFile.setInputFiles(path.join(root, "public/geometry/magnet.step"));
  await examplesButton.click();
  check("a custom import keeps the entered name and offers only its own source in the examples window",
    await exampleSelect.inputValue() === "-1" && await examplesDialog.getByRole("link").count() === 1
    && await examplesDialog.getByRole("link", {name:"magnet.step",exact:true}).isVisible());
  await examplesDialog.getByRole("button", {name:"Закрыть",exact:true}).click();
  assert.equal(await titleField.inputValue(), "STEP edited");
  await checkHints(dialog, "direct STEP import — discretization, Mz and output actions have tooltips");
  await dialog.getByLabel("Mz, кА/м",{exact:true}).fill("720");
  await dialog.getByLabel("Разбиение каждого ШГ (D1 D2 D3)",{exact:true}).fill("3 4 1");
  check("editing STEP parameters invalidates the former task", await saveTask.isDisabled());
  await buildTask.click();
  await dialog.getByText("1 ШГ · 12 ЭО · Mz = 720 кА/м",{exact:true}).waitFor();
  check("the built task can be saved directly before downloading its ZIP", await saveTask.isEnabled());
  const editedZip = await downloadZip("step-edited.zip", "Скачать задание ZIP");
  const expectedFiles = [...zipEntries(await readFile(await editedZip.path()))].map(([name, bytes]) =>
    [name, [...createHash("sha256").update(bytes).digest()].join(",")]
  ).sort(([a], [b]) => a.localeCompare(b));
  const savedFiles = async () => {
    const project = "clark.projects/Project/";
    return (await diskFiles())
      .filter(([name, hash]) => hash && name.startsWith(project + "STEP edited/"))
      .map(([name, hash]) => [name.slice(project.length), hash]);
  };
  assert.deepEqual(await savedFiles(), []);
  await saveTask.click(); await dialog.waitFor({state:"hidden"});
  // Project creation writes its own message into the unapproved-task marker. Both paths retain it.
  const taskData = manifest => manifest.map(([name, hash]) => name.endsWith("/input3XX/_nogo.e3d") ? [name] : [name, hash]);
  assert.deepEqual(taskData(await savedFiles()), taskData(expectedFiles));
  check("direct import selects the new editable task in its project", await page.locator("#listTask .listTask-item.selected").filter({hasText:"STEP edited"}).count() === 1);
  await open(directAction);
  check("reopening direct import starts with no file", await titleField.inputValue() === "" && await buildTask.isDisabled());
  await applyFirstExample();
  await page.waitForFunction(() => document.querySelector("#geometry-source-files").files[0]?.name === "TVV320_1.fem");
  await dialog.getByLabel("Название задания",{exact:true}).fill("STEP edited");
  await buildTask.click(); await saveTask.click();
  check("collision preserves the existing task and shows the name", (await dialog.getByRole("alert").innerText()).includes("STEP edited"));
  await checkHints(dialog, "direct FEMM import — circuit currents, length and output actions have tooltips");
  await titleField.fill("FEMM checked");
  await buildTask.click(); await saveTask.click(); await dialog.waitFor({state:"hidden"});
  await page.locator("#listTask .task-status-label").filter({hasText:"FEMM checked"}).dblclick();
  await button("Загрузить без сохранения").click(); // The fixture deliberately dirtied Original above.
  await page.waitForFunction(() => window.taskFixture.snapshot().model?.elements?.length === 24);
  await button("Проверить модель").click();
  await page.waitForFunction(() => window.taskFixture.exists("Project/FEMM checked/input3XX/_2d.e3d"), undefined, {timeout:60000});
  check("the reopened native 24-KV FEMM task is classified as planar by Editor", true);
  await page.locator(".tabs-header button").filter({hasText:/^Выбор задания$/}).click();
  await open(aiSection.getByRole("button", {name:"Процедурный импорт 2D-A…", exact:true}));
  const planar = page.getByRole("dialog", {name:"Процедурный импорт 2D-A", exact:true});
  await planar.getByRole("button", {name:"примеры", exact:true}).click();
  await exampleSelect.selectOption("0");
  await applyExample();
  await planar.getByRole("button", {name:"Построить крупные ШГ"}).waitFor();
  await checkHints(planar, "2D-A — machine, discretization, areas and gap controls have tooltips");
  assert.match(await planar.getByLabel("Допуск ширины рабочего зазора, мм").getAttribute("title"), /абсолютное отклонение/);
  assert.match(await planar.getByLabel("Допуск площади области, %", {exact:true}).getAttribute("title"), /процент/);
  await planar.getByRole("button", {name:"Построить крупные ШГ"}).click();
  const consent = planar.getByRole("checkbox", {name:/Подтверждаю замену/});
  await consent.waitFor({timeout:180000});
  await consent.check();
  await planar.getByRole("button", {name:"Назначить dp и построить задание"}).click();
  await planar.getByRole("link", {name:"Скачать задание ZIP"}).waitFor({timeout:90000});
  await checkHints(planar, "2D-A — calculated report and both forms of output have tooltips");
  await planar.getByRole("button", {name:"Закрыть", exact:true}).last().click();
  check("no request is sent to a model", modelRequests.length === 0);
  check("no uncaught browser errors", errors.length === 0);
  await writeFile(path.join(out, "checks.json"), JSON.stringify({ checks, errors, modelRequests, browser: browser.browser().version() }, null, 2) + "\n");
  console.log(`${checks.length} browser checks passed; artifacts: ${out}`);
} catch (error) {
  await page.screenshot({ path: path.join(out, "failure.png") }).catch(() => {});
  await writeFile(path.join(out, "failure.txt"), `${error.stack}\n${errors.join("\n")}\n${await page.locator("body").innerText().catch(() => "")}`);
  throw error;
} finally { await browser.close(); await server.close(); await rm(profile, { recursive: true, force: true }); }
