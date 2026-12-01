import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const native = process.argv.includes("--native");
const base = "/clark-editor/";
const server = await preview({ root: fileURLToPath(new URL("../", import.meta.url)), base,
  preview: { host: "127.0.0.1", port: 0, strictPort: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE, args: [
    "--no-sandbox", "--disable-dev-shm-usage", "--auto-accept-this-tab-capture", "--auto-select-tab-capture-source-by-title=E3D Editor",
  ] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(20000);
  await page.addInitScript(native => {
    let handle;
    const devices = navigator.mediaDevices, capture = devices.getDisplayMedia?.bind(devices);
    if (!native) devices.setCaptureHandleConfig = options => { handle = options.handle; };
    window.captureRequests = 0;
    devices.getDisplayMedia = async options => {
      window.captureRequests++;
      let stream;
      if (native) stream = await capture(options);
      else {
        const canvas = document.createElement("canvas");
        canvas.width = 480; canvas.height = 300;
        const ctx = canvas.getContext("2d");
        let frame = 0;
        function paint() { ctx.fillStyle = frame++ % 2 ? "#526273" : "#596673"; ctx.fillRect(0, 0, 480, 300); }
        paint(); const timer = setInterval(paint, 80);
        stream = canvas.captureStream(25);
        const track = stream.getVideoTracks()[0], stop = track.stop.bind(track);
        track.stop = () => { clearInterval(timer); stop(); };
        track.getCaptureHandle = () => ({ handle });
        track.getSettings = () => ({ displaySurface: "browser" });
      }
      [window.testTrack] = stream.getVideoTracks();
      return stream;
    };
  }, native);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${base}`);
  const button = name => page.getByRole("button", { name, exact: true });
  const access = page.getByRole("dialog", { name: "Доступ к проектам" });
  await page.getByRole("dialog", { name: "Общая информация" }).getByRole("button", { name: "Закрыть" }).click();
  await page.evaluate(async () => {
    const disk = await navigator.storage.getDirectory();
    window.testCatalog = await disk.getDirectoryHandle("clark.recording", { create: true });
    window.showDirectoryPicker = async () => disk;
  });
  await access.getByRole("button", { name: "Выбрать диск с проектами" }).click();
  await access.getByRole("button", { name: "Продолжить" }).click();
  await button("Открыть дополнительные функции").click();
  await button("Записать действия").click();
  const live = page.getByRole("group", { name: "Запись действий", exact: true });
  async function checkBar() {
    await live.waitFor();
    const sizes = await live.getByRole("button").evaluateAll(items => items.map(e => e.getBoundingClientRect().width));
    assert.ok(sizes.length === 4 && Math.min(...sizes) > 0 && Math.max(...sizes) - Math.min(...sizes) < 1, JSON.stringify(sizes));
    assert.equal(await live.getByRole("checkbox").count(), 0);
  }
  await checkBar();
  for (const id of ["general", "elements"]) {
    await page.locator(`.tabs-header [data-tab-id="${id}"]`).click();
    await checkBar();
  }
  await button("Открыть дополнительные функции").click();
  assert.ok(await button("Завершить запись").isVisible());
  await button("Закрыть дополнительные функции").click();
  await button("О программе").click();
  const about = page.getByRole("dialog", { name: "О программе E3D" });
  await about.waitFor(); await checkBar();
  await about.getByRole("button", { name: "Маркер", exact: true }).click();
  async function stroke(layer, a, b) {
    const box = await layer.boundingBox();
    await page.mouse.move(box.x + a[0]*box.width, box.y + a[1]*box.height);
    await page.mouse.down(); await page.mouse.move(box.x + b[0]*box.width, box.y + b[1]*box.height, { steps: 6 }); await page.mouse.up();
  }
  await stroke(about.getByLabel("Рисование поверх Editor"), [.38,.32], [.47,.40]);
  await about.getByRole("button", { name: "Управление", exact: true }).click();
  await about.getByRole("button", { name: "Маркер", exact: true }).click();
  await about.getByRole("button", { name: "Закрыть", exact: true }).click();
  await about.waitFor({ state: "hidden" });
  await button("Управление").click();
  await page.getByRole("button", { name: /^Что нового/ }).click();
  const news = page.getByRole("dialog", { name: "Что нового в Clark" });
  await news.getByRole("button", { name: "Ластик", exact: true }).click();
  await news.getByRole("button", { name: "Закрыть уведомления" }).click();
  await news.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.testTrack.readyState), "live");
  await button("Управление").click();
  await button("О программе").click();
  await page.waitForTimeout(500); await page.keyboard.press("Escape");
  const review = page.getByRole("dialog", { name: "Сохранить запись действий" });
  await review.waitFor(); assert.ok(await about.isVisible());
  assert.equal(await page.evaluate(() => window.captureRequests), 1);
  assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
  assert.equal(await review.getByRole("button", { name: /Сдвинуть|Переместить/ }).count(), 0);
  assert.ok(await review.getByText("USER_EDITOR_", { exact: true }).isVisible());
  await review.getByRole("textbox").fill("Проверка");
  const edit = name => review.getByRole("button", { name, exact: true });
  await edit("Кадрировать").click();
  const source = await review.locator("video").evaluate(v => [v.videoWidth,v.videoHeight]);
  const ink = review.getByLabel("Пометки и рамка кадрирования");
  await stroke(ink, [.25,.25], [.75,.75]);
  const dimensions = (await review.getByLabel("Размер сохраняемого кадра").innerText()).split(" × ").map(Number);
  await edit("Маркер").click(); await stroke(ink, [.39,.48],[.54,.48]);
  await edit("Ластик").click(); await stroke(ink, [.43,.48],[.46,.48]);
  assert.equal(await review.getByText("Удалить пометку").count(), 0);
  await edit("Маркер").click(); await stroke(ink, [.41,.48],[.62,.48]);
  await page.evaluate(() => {
    window.showSaveFilePicker = async options => {
      if (!await options.startIn.isSameEntry(window.testCatalog)) throw new Error("Unexpected save directory");
      window.savedName = options.suggestedName;
      return options.startIn.getFileHandle(options.suggestedName, { create: true });
    };
  });
  await edit("Сохранить WebM").click(); await review.waitFor({ state: "hidden", timeout: 120000 });
  const saved = await page.evaluate(async () => {
    const file = await (await window.testCatalog.getFileHandle(window.savedName)).getFile();
    const video = document.createElement("video"), url = URL.createObjectURL(file);
    try {
      await new Promise((ok,no) => { video.onloadedmetadata=ok; video.onerror=no; video.src=url; });
      return { name: file.name, size: [video.videoWidth,video.videoHeight], duration: video.duration };
    } finally { URL.revokeObjectURL(url); }
  });
  assert.equal(saved.name, "USER_EDITOR_Проверка.webm");
  assert.deepEqual(saved.size, dimensions);
  assert.ok(dimensions.every((n,i) => Math.abs(n-source[i]/2)<=3) && saved.duration > .4);
  assert.deepEqual(errors, []);
  console.log(`OK · ${native ? "browser tab" : "test pattern"} · ${saved.name} · ${source.join("×")} → ${dimensions.join("×")} · four equal controls and uninterrupted dialogs`);
} finally { await browser?.close(); await server.close(); }
