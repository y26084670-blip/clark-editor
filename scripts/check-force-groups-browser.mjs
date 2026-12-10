// Run with Node 24 and Playwright. The existing Editor fixture uses a real
// project directory in Chromium's private filesystem and the production App.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chooseProjectDisk } from "./browser-project-access.mjs";
import { forceOffsetParagraphs } from "../src/services/forceGroupHelp.js";

const root = fileURLToPath(new URL("../",import.meta.url));
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const server = await createServer({root,server:{host:"127.0.0.1",port:0,hmr:false},
    optimizeDeps:{include:["manifold-3d/manifold"]},
    plugins:[{name:"force-groups-fixture",configureServer(dev) {
        dev.middlewares.use(async (req,res,next) => {
            if (req.url !== "/__force-groups") return next();
            res.setHeader("Content-Type","text/html");
            res.end(await dev.transformIndexHtml(req.url,
                '<html><body><div id="root"></div><script type="module" src="/test/browser/editorFeatures.fixture.jsx"></script></body></html>'));
        });
    }}]});
await server.listen();
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE || undefined,
    args:["--no-sandbox","--disable-dev-shm-usage","--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
const url = `http://127.0.0.1:${server.httpServer.address().port}/__force-groups`;
const legacyHint = "Прежний способ задания площадок для расчета сил сохраняется. Для этого при отступе 0 (Общие параметры) задайте у всех областей группу 0  и обычную разделяющую поверхность для расчета сил по старой схеме.";

async function checkPanelLayout(page) {
    await page.waitForFunction(() => {
        const tab = [...document.querySelectorAll(".tab-content")].find(el => el.getClientRects().length);
        const panel = document.querySelector(".force-surface-window");
        return tab && panel && Math.abs(panel.offsetHeight - 0.9 * tab.offsetHeight) <= 2;
    });
    const panel = page.locator(".force-surface-window");
    const groups = await panel.evaluate(el => {
        function buttons(selector) {
            return [...el.querySelectorAll(selector)].map(button => {
                const {top, width} = button.getBoundingClientRect();
                const text = document.createRange();
                text.selectNodeContents(button);
                return {top, width, lines:text.getClientRects().length};
            });
        }
        return {topics:buttons("nav button"), actions:buttons(".force-surface-actions button")};
    });
    function equalRow(buttons, count) {
        assert.equal(buttons.length,count);
        for (const button of buttons) {
            assert.ok(Math.abs(button.top-buttons[0].top) < 1);
            assert.ok(Math.abs(button.width-buttons[0].width) < 1);
            if (page.viewportSize().width >= 1000) assert.equal(button.lines,1);
        }
    }
    equalRow(groups.topics,5);
    equalRow(groups.actions,3);
    return panel.boundingBox();
}

async function checkHelpColors(panel) {
    const {topics, darkSurfaces, dialog, reading, noticeText} = await panel.evaluate(el => {
        function colors(node) {
            const style = getComputedStyle(node);
            return {ink:style.color, background:style.backgroundColor, decoration:style.textDecorationLine};
        }
        return {
            topics:[...el.querySelectorAll("nav button")].map(button => ({
                ...colors(button), selected:button.getAttribute("aria-pressed") === "true",
            })),
            darkSurfaces:[el, ...el.querySelectorAll(".force-group-help-hint, .force-surface-actions button, .modal-window")]
                .map(colors),
            dialog:colors(el.querySelector(".force-surface-dialog")),
            reading:colors(el.querySelector(".force-group-help-reading")),
            noticeText:colors(el.querySelector(".modal-text")),
        };
    });
    const channels = rgb => rgb.match(/\d+/g).map(Number);
    assert.equal(topics.filter(topic => topic.selected).length,1);
    for (const topic of topics) {
        assert.equal(topic.ink,"rgb(0, 0, 0)");
        const [red, green, blue] = channels(topic.background);
        assert.ok(green > red && green > blue && green >= 150,topic.background);
        assert.equal(topic.decoration.includes("underline"),topic.selected);
    }
    for (const surface of darkSurfaces) {
        assert.ok(channels(surface.background).every(channel => channel < 100),surface.background);
        assert.ok(channels(surface.ink).every(channel => channel > 150),surface.ink);
    }
    assert.equal(dialog.background,"rgba(0, 0, 0, 0)");
    assert.equal(dialog.ink,darkSurfaces[0].ink);
    assert.equal(reading.background,"rgb(255, 255, 255)");
    assert.equal(reading.ink,"rgb(0, 0, 0)");
    assert.equal(noticeText.ink,darkSurfaces[0].ink);
}

async function checkForceParameterLabels(page) {
    await page.locator(".tabs-header button").getByText("Общие параметры", {exact:true}).click();
    const labels = page.locator('.tab-content:visible .tabulator-cell[tabulator-field="rowLabel"]');
    await labels.getByText("Шаг по времени", {exact:true}).waitFor();
    const names = await labels.evaluateAll(cells => cells.map(cell =>
        cell.querySelector(".data-editor-help-label > span")?.textContent ?? cell.textContent));
    const offsetName = "Сила: Отступ точки вычисления поля от внешней ЭП, мм";
    const expected = [
        "Сила: Вычисление силы/момента", "Сила: X - полюс для моментов",
        "Сила: Y - полюс для моментов", "Сила: Z - полюс для моментов",
        "Сила: Минимальный зазор между силовыми группами, мм", offsetName,
    ];
    const first = names.indexOf("Шаг по времени") + 1;
    assert.deepEqual(names.slice(first, first + expected.length), expected);
    assert.deepEqual(names.filter(name => name.startsWith("Сила: ")), expected);
    const label = labels.getByText(offsetName, {exact:true});
    const {color, textWidth, available} = await label.evaluate(span => {
        const cell = span.closest(".tabulator-cell");
        const style = getComputedStyle(cell);
        return {color:getComputedStyle(span).color, textWidth:span.parentElement.getBoundingClientRect().width,
            available:cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)};
    });
    assert.equal(color, "rgb(255, 96, 96)");
    assert.ok(available >= textWidth - 1 && available <= textWidth + 8,
        `Expected initial column to fit the offset label (${textWidth}px), got ${available}px`);
    const header = page.locator('.tab-content:visible .tabulator-col[tabulator-field="rowLabel"]').first();
    const initialWidth = (await header.boundingBox()).width;
    const snapshot = () => page.evaluate(() => ({model:editorFixture.model(), writes:editorFixture.writes.slice()}));
    const before = await snapshot();
    const tooltip = page.locator(".data-editor-help-tooltip:visible");
    const offsetRow = page.locator(".tab-content:visible .tabulator-row").filter({hasText:offsetName});
    const description = forceOffsetParagraphs.join("\n\n");
    for (const [target, expected] of [
        [label, `(forceFaceOffset) ${description}`],
        [offsetRow.locator('[tabulator-field="value"]'), description],
    ]) {
        await target.hover();
        await tooltip.waitFor();
        assert.equal(await tooltip.textContent(), expected);
        await header.hover();
        await tooltip.waitFor({state:"hidden"});
    }
    await page.getByRole("button",{name:`Справка по полю «${offsetName}»`,exact:true}).click();
    const windowBox = page.locator(".force-surface-window");
    await windowBox.getByRole("heading",{name:offsetName,exact:true}).waitFor();
    assert.equal(await windowBox.count(),1);
    assert.deepEqual(await windowBox.locator(".force-group-help-reading p").allTextContents(),forceOffsetParagraphs);
    const action = name => windowBox.getByRole("button",{name,exact:true});
    assert.ok(await action("Построить").isDisabled());
    assert.match(await action("Перевести в группу 0").getAttribute("title"),/выделенные в списке.*Запоминает их до закрытия панели/);
    assert.match(await action("Построить").getAttribute("title"),/контактам и зазорам.*столбец «Номер группы»/);
    assert.equal(await action("Закрыть").getAttribute("title"),"Закрыть панель.");
    const topics = windowBox.getByRole("navigation",{name:"Разделы справки по группам"});
    await topics.getByRole("button",{name:"Отступ",exact:true}).focus();
    await page.keyboard.press("Tab");
    const scenario = topics.getByRole("button",{name:"Полный сценарий",exact:true});
    assert.ok(await scenario.evaluate(el => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none"));
    await page.keyboard.press("Enter");
    await windowBox.getByRole("heading",{name:"Три куба в поле катушки"}).waitFor();
    await topics.getByRole("button",{name:"Оболочки",exact:true}).hover();
    await checkHelpColors(windowBox);
    const link = windowBox.getByRole("link");
    assert.ok(await link.evaluate(el => {
        const style = getComputedStyle(el);
        return style.color === "rgb(0, 0, 0)" && style.textDecorationLine.includes("underline");
    }));
    const lesson = await link.getAttribute("href");
    assert.match(lesson,/user-guide\/user\.html#lesson-three-cubes$/);
    const guide = await page.request.get(new URL(lesson,url).href);
    assert.ok(guide.ok());
    const html = await guide.text();
    assert.ok(html.includes('id="lesson-three-cubes"'));
    for (const paragraph of forceOffsetParagraphs) assert.ok(html.includes(`<p>${paragraph}</p>`));
    await windowBox.getByRole("button",{name:"Закрыть",exact:true}).click();
    assert.deepEqual(await snapshot(),before);
    const handle = header.locator("+ .tabulator-col-resize-handle");
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 50, y, {steps:5});
    await page.mouse.up();
    assert.ok(Math.abs((await header.boundingBox()).width - (initialWidth - 50)) <= 2);
    console.log(`PASS six force labels, initial width ${initialWidth}px and manual resize, both tooltips and help from General`);
}

async function checkMode(offset) {
    const page = await browser.newPage({viewport:{width:1920,height:1000}});
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    try {
        await page.goto(url);
        await page.waitForFunction(() => window.editorFixture?.ready);
        const initialRegions = await page.evaluate(async delta => {
            const {dataService} = await import("/src/services/dataService.js");
            const {serialize} = await import("/src/services/model/modelSerializer.js");
            const {recomputeModel} = await import("/src/services/model/modelCompute.js");
            const {default:elements} = await import("/src/services/schemas/elements.schema.js");
            const {default:regions} = await import("/src/services/schemas/regions.schema.js");
            const task = window.editorFixture;
            const general = JSON.parse(await task.read("input3XX/general.txt"));
            await task.put("input3XX/general.txt",JSON.stringify({...general,evalForce:true,forceFaceOffset:delta}));
            const rows = [0,7,0,0].map((take,i) => ({...dataService.createDefaultRecord(elements),
                name:`ШГ ${i+1}`,targ:0,geoType:0,take,dp:[[2],[2],[2]],
                geo:Array.from({length:8},(_,j)=>[6*i+(j&1),(j>>1)&1,(j>>2)&1])}));
            await task.put("input3XX/kvs.txt",serialize(rows,elements).map(r=>JSON.stringify(r)).join("\n"));
            const original = [{name:"Старая оболочка",forceGroup:7},{name:"Измерение",indCoil:1}].map(
                values=>({...dataService.createDefaultRecord(regions),geoType:0,
                    geo:[[0,4,0],[0,4,1],[1,4,1],[1,4,0]],...values}));
            const stored = serialize(recomputeModel(regions,original).model,regions);
            await task.put("input3XX/tks.txt",stored.map(r=>JSON.stringify(r)).join("\n"));
            return stored;
        },offset);
        await chooseProjectDisk(page);
        await page.locator("#listProject").selectOption("Project");
        await page.locator("#listTask .task-status-label").filter({hasText:/^Task$/}).dblclick();
        await page.waitForFunction(() => editorFixture.model().elements?.length === 4 && editorFixture.model().regions?.length === 2);
        await checkForceParameterLabels(page);
        await page.locator(".tabs-header button").getByText("Элементы",{exact:true}).click();
        const open = async () => {
            await page.getByRole("button",{name:"Открыть дополнительные функции"}).click();
            await page.locator(".side-panel").getByRole("button",{name:"Создание силовых групп"}).click();
            await windowBox.getByRole("heading",{name:"Автоматическое построение по контактам"}).waitFor();
            assert.equal(await button("По контактам").getAttribute("aria-pressed"),"true");
        };
        const windowBox = page.locator(".force-surface-window");
        const button = label => windowBox.getByRole("button",{name:label,exact:true});
        const select = index => page.evaluate(i => {
            const table = editorFixture.tables(".tabulator").find(t=>t.getData().some(r=>r.name==="ШГ 1"));
            table.deselectRow();
            table.getRows()[i].select();
        },index);
        const tab = name => page.locator(".tabs-header button").getByText(name,{exact:true}).click();
        const cardHelp = name => page.locator(".tab-content:visible").getByRole("button",{name:`Справка по полю «${name}»`,exact:true});
        const waitIds = expected => page.waitForFunction(ids =>
            editorFixture.model().elements.every((row,i) => row.take === ids[i]),expected);
        async function saveModel() {
            const before = await page.evaluate(() => editorFixture.writes.filter(f => f === "general.txt").length);
            await page.keyboard.press("Control+s");
            await page.waitForFunction(n => editorFixture.writes.filter(f => f === "general.txt").length > n, before);
            await page.locator('.save-button[aria-busy="false"]').waitFor();
        }
        await select(1);
        await cardHelp("Номер группы").click();
        await windowBox.getByRole("heading",{name:"Назначение номеров вручную"}).waitFor();
        const source = windowBox.getByText(/^ШГ с номером 0 участвуют/);
        assert.match(await source.innerText(),/отдельную поверхность не строят.*за пределами оболочек положительных групп.*оболочка может охватывать элементы с номером 0/);
        assert.match(await windowBox.locator(".force-group-help-hint").innerText(),/группы 7/);
        await button("Закрыть").click();
        await open();
        for (const index of [1,3]) {
            await select(index);
            await button("Перевести в группу 0").click();
            const modal = page.getByRole("dialog",{name:"Элементы группы 0 запомнены",exact:true});
            await modal.waitFor();
            assert.ok(await modal.evaluate(d=>d.matches(":modal")));
            assert.deepEqual(await page.evaluate(()=>editorFixture.model().elements.map(e=>e.take)),[0,0,0,0]);
            assert.equal(await page.evaluate(()=>editorFixture.model().regions.length),2);
            await modal.getByRole("button",{name:"ОК"}).click();
            if (index === 1) {
                await page.evaluate(() => editorFixture.tables(".tabulator").find(t=>t.getData().some(r=>r.name==="ШГ 1"))
                    .getRows()[2].getCell("name").setValue("ШГ 3а"));
                await page.waitForFunction(()=>editorFixture.model().elements[2].name==="ШГ 3а");
                assert.match(await windowBox.innerText(),/Запомнены для группы 0: 2/);
                const panelRect = await checkPanelLayout(page);
                await button("Номера групп").click();
                await windowBox.getByRole("heading",{name:"Назначение номеров вручную"}).waitFor();
                if (offset === 0) assert.equal(await windowBox.locator(".force-group-help-hint").textContent(),legacyHint);
                await tab("Области");
                await page.locator('.tab-content:visible .tabulator-row [tabulator-field="forceGroup"]').first().waitFor();
                await page.evaluate(() => editorFixture.tables(".tabulator").find(t =>
                    t.getData().some(r => r.forceGroup === 7)).getRows()[0].select());
                // Park the open panel on the side opposite the region card.
                const fieldHelp = cardHelp("Силовая группа");
                const fieldBox = await fieldHelp.boundingBox();
                const title = await windowBox.locator(".floating-window-titlebar").boundingBox();
                const viewportWidth = page.viewportSize().width;
                const left = fieldBox.x + fieldBox.width/2 > viewportWidth/2 ? 8 : viewportWidth - panelRect.width - 8;
                await page.mouse.move(title.x + 30,title.y + 16);
                await page.mouse.down();
                await page.mouse.move(left + 30,title.y + 16,{steps:8});
                await page.mouse.up();
                await fieldHelp.click();
                await windowBox.getByRole("heading",{name:"Площадки на вкладке «Области»"}).waitFor();
                assert.equal(await windowBox.count(),1);
                assert.ok(await button("Построить").isDisabled());
                assert.deepEqual(await page.evaluate(() => editorFixture.model().regions.map(r=>r.forceGroup)),[7,0]);
                await tab("Элементы");
                assert.match(await windowBox.innerText(),/Запомнены для группы 0: 2/);
                await button("По контактам").click();
                await windowBox.getByRole("heading",{name:"Автоматическое построение по контактам"}).waitFor();
                const afterSwitch = await checkPanelLayout(page);
                assert.equal(afterSwitch.width,panelRect.width);
                assert.equal(afterSwitch.height,panelRect.height);
            }
        }
        assert.match(await windowBox.innerText(),/Запомнены для группы 0: 2, 4/);
        assert.equal(await windowBox.locator("input, select").count(),0);
        const done = page.getByRole("dialog",{name:"Построение силовых групп завершено"});
        async function buildAndConfirm(expected) {
            await button("Построить").click();
            await waitIds(expected);
            await done.waitFor();
            assert.ok(await done.evaluate(d => d.matches(":modal")));
            assert.match(await done.innerText(),offset ? /решатель по внешним граням/ : /«Области».*замкнутую оболочку.*«Силовая группа»/s);
            await done.getByRole("button",{name:"ОК"}).click();
        }
        await buildAndConfirm([1,0,2,0]);
        await saveModel();
        await page.waitForFunction(async () =>
            (await editorFixture.read("input3XX/kvs.txt")).trim().split("\n").map(s=>JSON.parse(s).take).join() === "1,0,2,0");
        const saved = await page.evaluate(async () => ({
            general:JSON.parse(await editorFixture.read("input3XX/general.txt")),
            regions:(await editorFixture.read("input3XX/tks.txt")).trim().split("\n").filter(Boolean).map(s=>JSON.parse(s)),
        }));
        assert.equal(saved.general.forceFaceOffset,offset);
        assert.deepEqual(saved.regions,initialRegions);
        await button("Закрыть").click();
        await open();
        assert.doesNotMatch(await windowBox.innerText(),/Запомнены для группы 0:/);
        await buildAndConfirm([1,2,3,4]);
        await select(1);
        await button("Перевести в группу 0").click();
        await page.getByRole("dialog",{name:"Элементы группы 0 запомнены"}).getByRole("button",{name:"ОК"}).click();
        await select(1);
        await page.getByTitle("Переместить выделенные вверх",{exact:true}).filter({visible:true}).click();
        await windowBox.getByText(/порядок строк изменился/).waitFor();
        assert.doesNotMatch(await windowBox.innerText(),/Запомнены для группы 0:/);
        await button("Закрыть").click();
        await page.locator(".tabs-header button").getByText("Области",{exact:true}).click();
        async function forceDiagnostics() {
            await page.getByRole("button",{name:"Проверить модель",exact:true}).click();
            await page.locator(".model-validation-button.validation-button-success").waitFor();
            return page.evaluate(async () => {
                const {diagnosticService} = await import("/src/services/diagnosticService.js");
                return diagnosticService.diagnostics().map(d => d.message);
            });
        }
        const before = await forceDiagnostics();
        assert.equal(before.some(m => m.includes("Для группы 1 нет силовых площадок")),offset === 0);
        assert.equal(before.some(m => m.includes("Нет физических элементов группы 7")),offset === 0);
        await page.evaluate(() => {
            const table = editorFixture.tables(".tabulator").find(t => t.getData().some(r => r.forceGroup === 7));
            table.getRows()[0].getCell("forceGroup").setValue(1);
        });
        await page.waitForFunction(() => editorFixture.model().regions[0].forceGroup === 1);
        const after = await forceDiagnostics();
        assert.ok(!after.some(m => m.includes("Для группы 1 нет силовых площадок") || m.includes("Нет физических элементов группы 7")));
        assert.equal(after.some(m => m.includes("Для группы 3 нет силовых площадок")),offset === 0);
        await saveModel();
        await page.waitForFunction(async () => JSON.parse((await editorFixture.read("input3XX/tks.txt")).split("\n")[0]).forceGroup === 1);
        await page.locator(".tabs-header button").getByText("Элементы",{exact:true}).click();
        const current = page.locator(".tab-content:visible");
        const firstRow = current.locator(".tabulator-row").filter({has:page.locator('[tabulator-field="take"]')}).first();
        if (!(await firstRow.evaluate(row => row.classList.contains("tabulator-selected")))) {
            await firstRow.locator('[tabulator-field="rowLabel"]').click();
        }
        const input = current.locator('.record-card-column input[data-field="take"]');
        await input.fill("-12");
        await input.press("Enter");
        await page.waitForFunction(() => editorFixture.model().elements[0].take === -12);
        await open();
        await buildAndConfirm([-12,1,2,3]);
        await button("Закрыть").click();
        await saveModel();
        await page.waitForFunction(async () => JSON.parse((await editorFixture.read("input3XX/kvs.txt")).split("\n")[0]).take === -12);
        await cardHelp("Номер группы").click();
        for (const viewport of [{width:1440,height:900}, {width:1100,height:600},
            {width:590,height:460}, {width:360,height:640}]) {
            await page.setViewportSize(viewport);
            await checkPanelLayout(page);
            await page.waitForFunction(() => {
                const box = document.querySelector(".force-surface-window").getBoundingClientRect();
                const footer = document.querySelector(".force-surface-actions").getBoundingClientRect();
                return box.right <= innerWidth && box.bottom <= innerHeight && footer.bottom <= box.bottom;
            });
        }
        await button("Закрыть").click();
        assert.deepEqual(errors,[]);
        console.log(`PASS group-0 selection, signed group edit, rebuild, manual TK assignment, validation and save; offset=${offset}`);
    } finally {
        await page.close();
    }
}

try {
    await checkMode(0);
    await checkMode(.001);
} finally {
    await browser.close();
    await server.close();
}
