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
  // The same physical E key produces "у" in the Russian layout.
  const russianShortcut = () => page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
    code: "KeyE", key: "у", ctrlKey: true, bubbles: true, cancelable: true,
  })));
  assert.equal(await russianShortcut(), true);
  const tabs = page.locator(".tabs-header"), workspace = page.locator(".tabs-viewport");
  const before = [await tabs.boundingBox(), await workspace.boundingBox()];
  await button("Открыть дополнительные функции").click();
  await button("Записать действия").click();
  const live = page.getByRole("group", { name: "Запись действий", exact: true });
  async function checkBar(mode = "Управление") {
    const control = live.getByRole("button", { name: mode, exact: true });
    await control.waitFor();
    assert.equal(await live.getByRole("button").count(), 1);
    const cursor = await page.locator(".action-live-layer canvas").evaluate(canvas => {
      const style = getComputedStyle(canvas);
      return { cursor: style.cursor, events: style.pointerEvents };
    });
    if (mode === "Управление") assert.equal(cursor.events, "none");
    if (mode === "Маркер") assert.match(cursor.cursor, /url\(.+\) 3 26, crosshair/);
    if (mode === "Текст") assert.equal(cursor.cursor, "text");
    if (mode === "Ластик") assert.match(cursor.cursor, /url\(.+\) 7 24, crosshair/);
    const hint = live.getByText("переключение режимов: Ctrl-E, стоп: Esc", { exact: true });
    const yellow = "rgb(255, 211, 70)";
    assert.deepEqual(await control.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.color, style.borderColor];
    }), [yellow, yellow]);
    const keys = await hint.locator("kbd").evaluateAll(items => items.map(key => [key.textContent, getComputedStyle(key).color]));
    assert.deepEqual(keys, [["Ctrl-E", yellow], ["Esc", yellow]]);
    assert.notEqual(await hint.evaluate(element => getComputedStyle(element).color), yellow);
    const [buttonBox, hintBox] = await Promise.all([control.boundingBox(), hint.boundingBox()]);
    assert.ok(hintBox.x >= buttonBox.x + buttonBox.width && hintBox.y < buttonBox.y + buttonBox.height);
  }
  await checkBar();
  assert.deepEqual([await tabs.boundingBox(), await workspace.boundingBox()], before);
  const initial = await live.boundingBox(), path = await page.locator(".task-info-path").boundingBox();
  const center = page.viewportSize().width / 2;
  assert.ok(Math.abs(initial.x + initial.width/2 - center) < 1 && initial.y === 0);
  assert.ok(path.x <= center && center <= path.x + path.width && initial.y <= path.y);
  await button("Демо").click();
  await page.getByText("Демонстрационная задача", { exact:true }).and(page.locator(".task-info-path-value")).waitFor();
  assert.deepEqual(await live.boundingBox(), initial);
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
  await page.keyboard.press("Control+e"); await checkBar("Маркер");
  async function stroke(layer, a, b) {
    const box = await layer.boundingBox();
    await page.mouse.move(box.x + a[0]*box.width, box.y + a[1]*box.height);
    await page.mouse.down(); await page.mouse.move(box.x + b[0]*box.width, box.y + b[1]*box.height, { steps: 6 }); await page.mouse.up();
  }
  const liveInk = about.getByLabel("Рисование поверх Editor");
  const hasInk = () => liveInk.evaluate(c => c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v));
  const bar = await live.boundingBox();
  // Drag the border in marker mode; neither the active tool nor the ink should change.
  await page.mouse.move(bar.x+2, bar.y+6); await page.mouse.down();
  await page.mouse.move(682, 601, {steps:12}); await page.mouse.up();
  const moved = await live.boundingBox();
  assert.ok(Math.abs(moved.x-680) < 1 && Math.abs(moved.y-595) < 1);
  assert.ok(Math.abs(moved.width-bar.width) < 1 && moved.height===bar.height);
  await checkBar("Маркер"); assert.equal(await hasInk(), false);
  await stroke(liveInk, [.38,.32], [.47,.40]); assert.ok(await hasInk());
  assert.equal(await russianShortcut(), false); await checkBar("Текст");
  const field = about.getByRole("textbox", { name: "Текст пометки", exact: true });
  await stroke(liveInk, [.38,.48], [.38,.48]); await page.keyboard.insertText("Катушка");
  assert.equal(await field.inputValue(), "Катушка");
  assert.deepEqual(await field.evaluate(e => [getComputedStyle(e).fontSize, getComputedStyle(e).color]), ["25px", "rgb(255, 211, 70)"]);
  assert.equal(await russianShortcut(), false); await checkBar("Ластик");
  await field.waitFor({ state: "hidden" });
  await stroke(liveInk, [.425,.36], [.43,.365]); assert.ok(await hasInk());
  await stroke(liveInk, [.395,.49], [.395,.49]); assert.equal(await hasInk(), false);
  await page.keyboard.press("Control+e"); await checkBar();
  await about.getByRole("button", { name: "Управление", exact: true }).click(); await checkBar("Маркер");
  await about.getByRole("button", { name: "Закрыть", exact: true }).click();
  await about.waitFor({ state: "hidden" });
  await button("Маркер").click(); await button("Текст").click(); await button("Ластик").click();
  await page.getByRole("button", { name: /^Что нового/ }).click();
  const news = page.getByRole("dialog", { name: "Что нового в Clark" });
  await page.keyboard.press("Control+e"); await page.keyboard.press("Control+e"); await checkBar("Текст");
  await page.keyboard.press("Control+e"); await checkBar("Ластик");
  await news.getByRole("button", { name: "Закрыть уведомления" }).click();
  await news.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.testTrack.readyState), "live");
  await button("Ластик").click();
  await button("О программе").click();
  await page.keyboard.press("Control+e"); await page.keyboard.press("Control+e"); await checkBar("Текст");
  await stroke(liveInk, [.37,.59], [.37,.59]); await page.keyboard.insertText("Поле 25");
  const reopened = await live.boundingBox();
  assert.ok(Math.abs(reopened.x-moved.x) < 1 && Math.abs(reopened.y-moved.y) < 1);
  const toolbarBounds = await live.locator("button, kbd").evaluateAll(nodes => nodes.map(node => {
    const r = node.getBoundingClientRect();
    return { x:r.x/innerWidth, y:r.y/innerHeight, w:r.width/innerWidth, h:r.height/innerHeight };
  }));
  assert.equal(await field.evaluate(e => e === document.activeElement), true);
  const labelBounds = await field.evaluate(input => {
    const r = input.getBoundingClientRect();
    return { x: r.x/innerWidth, y: r.y/innerHeight, w: r.width/innerWidth, h: r.height/innerHeight };
  });
  if (native) {
    // Wait until the tab capture itself has delivered the typed glyphs.
    await page.evaluate(async ({x,y,w,h}) => {
      const probe = document.createElement("video");
      probe.muted = true; probe.srcObject = new MediaStream([window.testTrack]);
      try {
        await probe.play();
        const canvas = document.createElement("canvas");
        canvas.width = probe.videoWidth; canvas.height = probe.videoHeight;
        const ctx = canvas.getContext("2d", {willReadFrequently:true});
        for (let attempt=0; attempt<40; attempt++) {
          ctx.drawImage(probe, 0, 0);
          const area = ctx.getImageData(x*canvas.width, y*canvas.height, w*canvas.width, h*canvas.height).data;
          let count = 0;
          for (let i=0; i<area.length; i+=4) if (area[i]>180 && area[i+1]>130 && area[i+2]<120) count++;
          if (count > 20) return;
          await new Promise(resolve => setTimeout(resolve, 80));
        }
        throw new Error(`No text in the live track at ${[x,y,w,h]} on ${canvas.width}×${canvas.height}`);
      } finally { probe.pause(); probe.srcObject = null; }
    }, labelBounds);
  }
  await page.waitForTimeout(1100); await page.keyboard.press("Escape");
  const review = page.getByRole("dialog", { name: "Сохранить запись действий" });
  await review.waitFor(); assert.ok(await about.isVisible());
  assert.equal(await page.evaluate(() => window.captureRequests), 1);
  assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
  assert.equal(await russianShortcut(), true);
  const tools = review.getByRole("group", { name: "Правка записи" });
  assert.deepEqual(await tools.getByRole("button").allTextContents(), ["Кадрировать"]);
  const cropButton = tools.getByRole("button", { name: "Кадрировать", exact: true });
  const [cropBox, helpBox] = await Promise.all([cropButton.boundingBox(), tools.getByText(/Обведите мышью область/).boundingBox()]);
  assert.ok(helpBox.x >= cropBox.x + cropBox.width && helpBox.y < cropBox.y + cropBox.height);
  assert.ok(await review.getByText("USER_EDITOR_", { exact: true }).isVisible());
  await review.getByRole("textbox").fill("Проверка");
  const edit = name => review.getByRole("button", { name, exact: true });
  await cropButton.click();
  const source = await review.locator("video").evaluate(v => [v.videoWidth,v.videoHeight]);
  const ink = review.getByLabel("Рамка кадрирования", { exact: true });
  const output = review.getByLabel("Размер сохраняемого кадра");
  await stroke(ink, [.1,.1], [.5,.5]);
  assert.notEqual(await output.innerText(), source.join(" × "));
  await cropButton.click();
  assert.equal(await cropButton.getAttribute("aria-pressed"), "false");
  assert.equal(await output.innerText(), source.join(" × "));
  await cropButton.click();
  await stroke(ink, [.25,.25], [.75,.75]);
  const dimensions = (await output.innerText()).split(" × ").map(Number);
  await page.evaluate(() => {
    window.showSaveFilePicker = async options => {
      if (!await options.startIn.isSameEntry(window.testCatalog)) throw new Error("Unexpected save directory");
      window.savedName = options.suggestedName;
      return options.startIn.getFileHandle(options.suggestedName, { create: true });
    };
  });
  await edit("Сохранить WebM").click(); await review.waitFor({ state: "hidden", timeout: 120000 });
  const saved = await page.evaluate(async ({ native, regions }) => {
    const file = await (await window.testCatalog.getFileHandle(window.savedName)).getFile();
    const video = document.createElement("video"), url = URL.createObjectURL(file);
    try {
      await new Promise((ok,no) => { video.onloadeddata=ok; video.onerror=no; video.src=url; });
      const yellowPixels = [];
      if (native) {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d", {willReadFrequently:true});
        // Map the input, relocated mode button and both shortcut labels into the central crop.
        for (const beforeEnd of [.8, .55, .3, .05]) {
          await new Promise(ok => { video.onseeked = ok; video.currentTime = Math.max(.01, video.duration-beforeEnd); });
          ctx.drawImage(video, 0, 0);
          yellowPixels.push(regions.map(({x,y,w,h}) => {
            const area = ctx.getImageData((x-.25)*2*canvas.width, (y-.25)*2*canvas.height, w*2*canvas.width, h*2*canvas.height).data;
            let count = 0;
            // VP9 blends chroma on thin text and borders; measure their yellow contrast.
            for (let i=0; i<area.length; i+=4) {
              const r=area[i], g=area[i+1], b=area[i+2];
              if (r>160 && g>120 && r>=g && r-b>45 && g-b>30) count++;
            }
            return count;
          }));
        }
      }
      return { name: file.name, size: [video.videoWidth,video.videoHeight], duration: video.duration, yellowPixels };
    } finally { URL.revokeObjectURL(url); }
  }, { native, regions: [labelBounds, ...toolbarBounds] });
  assert.equal(saved.name, "USER_EDITOR_Проверка.webm");
  if (native) assert.ok(saved.yellowPixels.some(([label,button,ctrl,esc]) => label>20 && button>20 && ctrl>=5 && esc>=5), JSON.stringify(saved));
  assert.deepEqual(saved.size, dimensions);
  assert.ok(dimensions.every((n,i) => Math.abs(n-source[i]/2)<=3) && saved.duration > .4);
  assert.deepEqual(errors, []);
  console.log(`OK · ${native ? "browser tab" : "test pattern"} · ${saved.name} · ${source.join("×")} → ${dimensions.join("×")} · four cursors, live text, unchanged layout, toolbar dragged over dialogs${native ? " and decoded in cropped WebM" : ""}`);
} finally { await browser?.close(); await server.close(); }
