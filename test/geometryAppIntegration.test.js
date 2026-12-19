import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appUrl = new URL("../src/App.jsx", import.meta.url);
const taskInfoBarUrl = new URL("../src/TaskInfoBar.jsx", import.meta.url);
const taskInfoBarStylesUrl = new URL("../src/TaskInfoBar.css", import.meta.url);
const packageUrl = new URL("../package.json", import.meta.url);
const aboutIconUrl = new URL("../src/assets/zaica.BMP", import.meta.url);

test("App hosts one global modeless geometry viewer", async () => {
    const source = await readFile(appUrl, "utf8");

    assert.match(source, /import \{ GeometryViewerWindow \}/u);
    assert.match(source, /const \[geometryViewerOpen, setGeometryViewerOpen\]/u);
    assert.match(source, /<GeometryViewerWindow/u);
    assert.match(source, /const geometryModel = createMemo/u);
    assert.match(source, /model=\{geometryModel\(\)\}/u);
    assert.match(source, /selectedGeometryElementIndices/u);
    assert.match(source, /selectedGeometryRegionIndices/u);
    assert.match(source, /onRecordSelectionChange=\{handleGeometryRecordSelectionChange\}/u);
    assert.match(source, /selections=\{geometrySelections\(\)\}/u);
    assert.match(source, /selectionService\.loadedTaskHandle\(\)/u);
    assert.match(source, /setSelectedGeometryElementIndices\(\[\]\)/u);
    assert.match(source, /setSelectedGeometryRegionIndices\(\[\]\)/u);
    assert.match(source, /setGeometryViewerOpen\(false\)/u);
    assert.match(source, /geometryViewerButton\?\.focus\(\)/u);
});

test("task bar opens geometry viewer only for a loaded task", async () => {
    const [app, source, styles] = await Promise.all([
        readFile(appUrl, "utf8"),
        readFile(taskInfoBarUrl, "utf8"),
        readFile(taskInfoBarStylesUrl, "utf8"),
    ]);

    assert.match(app, /path=\{selectionService\.loadedTaskPath\(\)\}/u);
    const button = source.match(/<button\b[^>]*class="geometry-button"[^>]*>/u)?.[0] ?? "";
    assert.match(button, /disabled=\{!props\.path\}/u);
    assert.match(button, /onClick=\{props\.onGeometryViewerToggle\}/u);
    assert.match(button, /aria-pressed=\{props\.geometryViewerOpen\}/u);
    assert.match(button, /Закрыть 3D-просмотр геометрии/u);
    assert.match(button, /Открыть 3D-просмотр геометрии/u);

    // Test the shared toolbar rules, which override the standalone 3D button.
    const toolbarRules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
        .filter(([, selectors]) => selectors.includes(".validation-controls") && selectors.includes(".geometry-button"));
    const rulesFor = pattern => toolbarRules
        .filter(([, selectors]) => pattern.test(selectors))
        .map(([, , body]) => body).join("\n");
    const normal = rulesFor(/:is\([^)]*\.geometry-button\b[^)]*\)\s*$/u);
    assert.match(normal, /height:\s*26px;/u);
    assert.match(normal, /\scolor:\s*[^;]+;/u);
    assert.match(normal, /font-weight:\s*700;/u);
    const backgrounds = [normal, rulesFor(/:hover:not\(:disabled\)/u), rulesFor(/\[aria-pressed="true"\]/u)]
        .map(css => css.match(/\bbackground:\s*([^;]+);/u)?.[1].trim());
    assert.ok(backgrounds.every(Boolean), "3D needs normal, hover and pressed backgrounds");
    assert.equal(new Set(backgrounds).size, 3);
    assert.match(
        styles,
        /\.task-info-path\s*\{[^}]*font-size:\s*15px;/su,
    );
});

test("task bar exposes an always available modal about dialog", async () => {
    const source = await readFile(taskInfoBarUrl, "utf8");
    const styles = await readFile(taskInfoBarStylesUrl, "utf8");
    const aboutIcon = await readFile(aboutIconUrl);
    const aboutButton = source.match(
        /<button\s+ref=\{\(el\) => \(aboutButton = el\)\}[\s\S]*?<\/button>/u,
    )?.[0] ?? "";

    assert.match(source, /const \[aboutOpen, setAboutOpen\] = createSignal\(false\)/u);
    assert.match(source, /import aboutIconUrl from "\.\/assets\/zaica\.BMP";/u);
    assert.equal(aboutIcon.subarray(0, 2).toString("ascii"), "BM");
    assert.match(aboutButton, /class="about-button"/u);
    assert.match(aboutButton, /title="О программе"/u);
    assert.match(aboutButton, /aria-label="О программе"/u);
    assert.match(aboutButton, /aria-haspopup="dialog"/u);
    assert.match(aboutButton, /onClick=\{\(\) => setAboutOpen\(true\)\}/u);
    assert.match(aboutButton, /class="about-button-image"/u);
    assert.match(aboutButton, /src=\{aboutIconUrl\}/u);
    assert.match(aboutButton, /alt=""/u);
    assert.match(aboutButton, /aria-hidden="true"/u);
    assert.doesNotMatch(aboutButton, />\s*\?\s*</u);
    assert.doesNotMatch(aboutButton, /disabled/u);
    assert.match(source, /class="about-dialog"/u);
    assert.match(source, /aboutDialog\.showModal\(\)/u);
    assert.match(source, /aboutButton\?\.focus\(\)/u);
    assert.match(source, /class="about-close-button"[^>]*onClick=\{closeAbout\}/u);
    assert.match(source, /class="about-dialog"[^<]*onCancel=\{[^}]*closeAbout\(\)/u);
    assert.match(source, /function closeAbout\(\)\s*\{[^}]*horseScene\?\.stop\([^}]*setAboutOpen\(false\)/u);
    assert.match(source, /aboutDialog\.close\(\)/u);
    assert.match(source, /<h2[^>]*>О программе E3D<\/h2>/u);
    assert.match(source, /<span>Программа предназначена для подготовки,<\/span>/u);
    assert.match(source, /<span>проверки, сохранения и визуализации<\/span>/u);
    assert.match(source, /<span>исходных данных расчётных задач Clark,<\/span>/u);
    assert.match(source, /<span>включая геометрию, параметры модели<\/span>/u);
    assert.match(source, /<span>и характеристики материалов\.<\/span>/u);
    assert.match(source, /Разработчик: ChatGPT 5\.6 Sol/u);
    assert.match(source, /Куратор: Кулаев Ю\./u);
    assert.match(source, /<div>2026 г\.<\/div>/u);
    assert.match(source, /class="about-separator" aria-hidden="true"/u);
    assert.match(
        source,
        /class="about-separator" aria-hidden="true"[\s\S]*?class="about-version">Версия: \{packageMetadata\.version\}<\/div>/u,
    );
    assert.match(source, /import packageMetadata from "\.\.\/package\.json";/u);
    const packageMetadata = JSON.parse(await readFile(packageUrl, "utf8"));
    const lockMetadata = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
    assert.match(packageMetadata.version, /^\d+\.\d+\.\d+$/u);
    assert.equal(lockMetadata.version, packageMetadata.version);
    assert.equal(lockMetadata.packages[""].version, packageMetadata.version);
    assert.match(source, /class="about-curator-stack"/u);
    assert.match(
        styles,
        /\.about-dialog\s*\{[^}]*width:\s*max-content;[^}]*max-width:\s*calc\(100vw - 48px\);[^}]*padding:\s*18px 20px;[^}]*background:\s*#20262d;[^}]*color:\s*#f0f4f7;/su,
    );
    assert.match(
        styles,
        /\.about-button\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/su,
    );
    assert.match(
        styles,
        /\.about-button-image\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*object-fit:\s*contain;/su,
    );
    assert.match(
        styles,
        /\.about-separator\s*\{[^}]*border-top:\s*1px dashed rgba\(240, 244, 247, \.38\);/su,
    );
    assert.match(
        styles,
        /\.about-version\s*\{[^}]*font-size:\s*14px;[^}]*font-weight:\s*600;/su,
    );
    assert.match(
        styles,
        /\.about-curator-stack\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*max-content;[^}]*gap:\s*4px;/su,
    );
    assert.match(
        styles,
        /\.about-close-button\s*\{[^}]*margin-top:[^;]*var\(--about-close-height\)[^;]*;[^}]*color:\s*#f0f4f7;[^}]*background:\s*#3a4650;/u,
    );
    assert.match(styles, /\.about-content\s*>\s*\.about-close-button\s*\{[^}]*align-self:\s*center;/u);
});
