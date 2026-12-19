import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const files = {
    appCss: new URL("../src/App.css", import.meta.url),
    editor: new URL(
        "../src/components/editors/DataEditor.jsx",
        import.meta.url,
    ),
    tasks: new URL("../src/tabs/Tasks.jsx", import.meta.url),
    tasksCss: new URL("../src/tabs/Tasks.css", import.meta.url),
    materials: new URL(
        "../src/tabs/MaterialLibraryTab.css",
        import.meta.url,
    ),
};

test("active tabs fill their content area without the gray page background", async () => {
    const [appCss, editor, tasks, tasksCss, materials] = await Promise.all([
        readFile(files.appCss, "utf8"),
        readFile(files.editor, "utf8"),
        readFile(files.tasks, "utf8"),
        readFile(files.tasksCss, "utf8"),
        readFile(files.materials, "utf8"),
    ]);

    assert.doesNotMatch(appCss, /background:\s*gray/u);
    assert.match(appCss, /\.tab-content\s*\{[^}]*position:\s*relative;/u);
    assert.match(appCss, /\.tab-content\s*\{[^}]*overflow:\s*hidden;/u);

    assert.match(editor, /position:\s*"absolute"/u);
    assert.match(editor, /inset:\s*"0"/u);
    assert.match(tasks, /import\s+["']\.\/Tasks\.css["']/u);
    assert.match(tasks, /class="tasks-scroll-viewport"\s*>\s*<div\s+class="tasks-layout"/u);
    const viewport = tasksCss.match(/\.tasks-scroll-viewport\s*\{([^}]*)\}/u)?.[1] ?? "";
    assert.match(viewport, /position:\s*absolute;/u);
    assert.match(viewport, /inset:\s*0;/u);
    assert.match(viewport, /overflow:\s*auto;/u);
    assert.doesNotMatch(viewport, /position:\s*fixed|top:\s*90px|bottom:\s*10px/u);

    for (const source of [editor, tasks]) {
        assert.doesNotMatch(source, /position:\s*"fixed"/u);
        assert.doesNotMatch(source, /top:\s*"90px"/u);
        assert.doesNotMatch(source, /bottom:\s*"10px"/u);
    }

    assert.match(
        materials,
        /\.material-library-tab\s*\{[^}]*position:\s*absolute;/u,
    );
    assert.match(
        materials,
        /\.material-library-tab\s*\{[^}]*inset:\s*0;/u,
    );
    assert.doesNotMatch(materials, /position:\s*fixed;/u);
});

test("graph tabs align their initial vertical divisions", async () => {
    const [editor, tasksCss] = await Promise.all([
        readFile(files.editor, "utf8"),
        readFile(files.tasksCss, "utf8"),
    ]);

    assert.match(
        editor,
        /const \[mainTableRatio, setMainTableRatio\] = createSignal\(0\.65\)/u,
    );
    const lowerRuleStart = tasksCss.indexOf(
        ".data-editor-lower.with-graph .data-editor-detail {",
    );
    const lowerRule = tasksCss.slice(
        lowerRuleStart,
        tasksCss.indexOf("}", lowerRuleStart),
    );

    assert.ok(lowerRuleStart >= 0);
    assert.match(lowerRule, /flex:\s*0 0 calc\(65% - 3px\)/u);
});
