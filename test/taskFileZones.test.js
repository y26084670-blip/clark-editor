import assert from "node:assert/strict";
import test from "node:test";
import { clearProjectInputZones, inputZoneFor, publishInputZone, readInputZones } from "../src/services/taskFileZones.js";

const path = "Проект/Расчёт";
function catalog() {
  const id = crypto.randomUUID();
  const marker = { schemaVersion: 1, workspaceId: id, rootName: "CLARK.Tests", bindingState: "bound", inputZonesVersion: 1 };
  const report = { version: 1, workspaceId: id, requestId: crypto.randomUUID(),
    blocked: [path], unknown: [], inputBlocked: [], inputUnknown: [] };
  const root = {
    name: "clark.tests", kind: "directory",
    async getFileHandle(name) {
      assert.ok(["clark.workspace.json", "clark.file-zones.json"].includes(name));
      return { async getFile() {
        return { text: () => name === "clark.workspace.json" ? JSON.stringify(marker) : root.readReport() };
      } };
    },
    readReport: () => "\uFEFF" + JSON.stringify(report),
  };
  return { id, marker, report, root, zone: (name = path) => inputZoneFor(id, name) };
}

test("only input marks from the correct binding affect a name, regardless of case and Unicode normalization", async () => {
  const first = catalog(), second = catalog();
  first.report.inputBlocked = [path.normalize("NFD").toUpperCase()];
  first.report.inputUnknown = ["Проект/Другое"];
  assert.equal(await readInputZones(first.root), first.id);
  assert.equal(await readInputZones(second.root), second.id);
  assert.equal(first.zone().blocked, true);
  assert.equal(first.zone("Проект/Другое").unknown, true);
  assert.equal(first.zone("Другой проект/Расчёт").blocked, false);
  assert.equal(second.zone().blocked, false);
  assert.equal(second.zone().unknown, false);
});

test("old, unbound, renamed and cloud catalogs do not claim a status", async () => {
  for (const change of [{ inputZonesVersion: undefined }, { bindingState: "pending" }, { rootName: "clark.other" }]) {
    const { marker, root } = catalog();
    Object.assign(marker, change);
    assert.equal(await readInputZones(root), null);
  }
  assert.equal(await readInputZones({ cloud: true }), null);
  assert.equal(inputZoneFor(null, path).message, "");
});

test("missing, malformed and foreign reports cannot confirm removal of marks", async () => {
  for (const invalid of [null, "{", { workspaceId: crypto.randomUUID() }, { inputBlocked: ["task"] },
    { inputUnknown: null }, { requestId: "" }, { version: 2 }]) {
    const { root, id, report, zone } = catalog();
    root.readReport = () => invalid && typeof invalid === "object" ? JSON.stringify({ ...report, ...invalid }) : invalid;
    assert.equal(await readInputZones(root), id);
    assert.equal(zone().unknown, true);
    assert.equal(zone().blocked, false);
    publishInputZone(id, path, "clear");
    assert.equal(zone().unknown, false);
    assert.equal(zone("Проект/Другое").unknown, true);
  }
});

test("a failed check warns without hiding the previous mark, a confirmed clear removes both", async () => {
  const { root, report, zone } = catalog();
  report.inputBlocked = [path];
  await readInputZones(root);
  report.inputBlocked = [];
  report.inputUnknown = [path];
  await readInputZones(root);
  assert.equal(zone().blocked, true);
  assert.equal(zone().unknown, true);
  assert.match(zone().message, /Ранее/u);
  report.inputUnknown = [];
  await readInputZones(root);
  assert.equal(zone().message, "");
});

test("a stale scan cannot override a save, but an explicit new scan can", async () => {
  const { id, report, root, zone } = catalog();
  report.inputBlocked = [path];
  await readInputZones(root);
  publishInputZone(id, path, "clear");
  await readInputZones(root);
  assert.equal(zone().blocked, false);
  report.requestId = crypto.randomUUID();
  await readInputZones(root);
  assert.equal(zone().blocked, true);
  root.readReport = () => { throw new Error("Access denied"); };
  await readInputZones(root);
  assert.equal(zone().blocked, true);
  assert.equal(zone().unknown, true);
});

test("a read started before the save cannot undo the reply when it finishes later", async () => {
  const { root, id, zone, report } = catalog();
  await readInputZones(root);
  const started = Promise.withResolvers(), delayed = Promise.withResolvers();
  root.readReport = () => { started.resolve(); return delayed.promise; };
  const reading = readInputZones(root);
  await started.promise;
  publishInputZone(id, path, "blocked");
  delayed.resolve(JSON.stringify(report));
  await reading;
  assert.equal(zone().blocked, true);
  assert.equal(zone().unknown, false);
});

function projectFixture() {
  const { root, id, marker, zone, report } = catalog();
  marker.projectInputsVersion = 1;
  const files = new Map(), calls = [];
  const original = root.getFileHandle;
  root.getFileHandle = async (name, { create } = {}) => {
    if (name === "clark.workspace.json" || name === "clark.file-zones.json") return original(name);
    assert.match(name, /^clark\.project-inputs-[0-9a-f-]{36}(\.result)?\.json$/u);
    if (!create && !files.has(name)) throw new DOMException("missing", "NotFoundError");
    return {
      async getFile() { return { text: () => files.get(name) }; },
      async createWritable() {
        let data;
        return { async write(text) { data = text; }, async close() { files.set(name, data); } };
      },
    };
  };
  root.removeEntry = async name => { files.delete(name); };
  function run(reply = {}, tasks = ["Расчёт", "Второе"], project = "Проект", options = {}) {
    return clearProjectInputZones(root, marker, project, tasks, { timeoutMs: 0, ...options,
      openProtocol(uri) {
        const url = new URL(uri);
        assert.equal(url.protocol, "clark:");
        assert.equal(url.hostname, "project-inputs");
        assert.deepEqual([...url.searchParams.keys()], ["workspace", "request"]);
        assert.equal(url.searchParams.get("workspace"), id);
        const requestId = url.searchParams.get("request"), base = "clark.project-inputs-" + requestId;
        const header = { schemaVersion: 1, workspaceId: id, requestId, projectName: project };
        const proof = JSON.parse(files.get(base + ".json"));
        assert.deepEqual(proof, { ...header, tasks });
        calls.push(proof);
        if (!reply) return;
        const fields = typeof reply === "function" ? reply() : reply;
        files.set(base + ".result.json", "\uFEFF" + JSON.stringify({ ...header, state: "completed",
          clearedCount: 0, errorCount: 0, inputBlocked: [], inputUnknown: [], ...fields }));
      } });
  }
  return { root, marker, report, zone, calls, files, run };
}

test("one request updates only the selected project's fresh task list, including mixed results and retries", async () => {
  const f = projectFixture();
  const other = "Другой проект/Расчёт", omitted = "Проект/Не в списке";
  f.report.inputBlocked = [path, other, omitted];
  await readInputZones(f.root);
  const result = await f.run({ inputBlocked: ["Проект/Второе"], inputUnknown: ["Проект/Расчёт"],
    clearedCount: 7, errorCount: 2, message: "Не удалось записать отчёт." }, ["Расчёт", "Второе", "Новое"]);
  assert.deepEqual(result, { taskCount: 3, blockedCount: 1, unknownCount: 1, clearedCount: 7,
    errorCount: 2, message: "Не удалось записать отчёт." });
  assert.equal(f.calls.length, 1);
  assert.equal(f.files.size, 0);
  assert.equal(f.zone().blocked, true);
  assert.equal(f.zone().unknown, true);
  assert.equal(f.zone("Проект/Второе").blocked, true);
  assert.equal(f.zone("Проект/Новое").message, "");
  await f.run({ clearedCount: 2 });
  await readInputZones(f.root);
  assert.equal(f.zone().message, "");
  assert.equal(f.zone("Проект/Второе").message, "");
  assert.equal(f.zone(other).blocked, true);
  assert.equal(f.zone(omitted).blocked, true);
  assert.notEqual(f.calls[0].requestId, f.calls[1].requestId);
  assert.equal(f.files.size, 0);
});

test("no project command for unsupported, empty, changed or invalid selections", async () => {
  for (const change of [{ projectInputsVersion: undefined }, { bindingState: "pending" }, { rootName: "clark.other" }]) {
    const f = projectFixture();
    Object.assign(f.marker, change);
    assert.equal(await f.run(), null);
    assert.equal(f.calls.length, 0);
  }
  const f = projectFixture();
  assert.equal(await f.run({}, []), null);
  assert.equal(await f.run({}, ["А"], "Проект", { isCurrent: () => false }), null);
  for (const name of ["..", "C:", "A/B", "A\\B", "a.txt.", "NUL", ""]) {
    await assert.rejects(f.run({}, [name]), /имена/u);
    await assert.rejects(f.run({}, ["A"], name), /имена/u);
  }
  await assert.rejects(f.run({}, ["А", "а"]), /имена/u);
  await assert.rejects(f.run({}, Array.from({ length: 10001 }, (_, i) => String(i))), /велик/u);
  f.root.cloud = true;
  assert.equal(await f.run(), null);
  f.root.cloud = false;
  const stale = { ...f.marker, workspaceId: crypto.randomUUID() };
  await assert.rejects(clearProjectInputZones(f.root, stale, "Проект", ["А"]), /Привязка/u);
  assert.equal(f.calls.length, 0);
  assert.equal(f.files.size, 0);
});

test("project denial, timeout and invalid or unrelated results preserve prior marks and warn only on requested tasks", async () => {
  const f = projectFixture();
  f.report.inputBlocked = [path];
  await readInputZones(f.root);
  for (const reply of [null, { state: "error", message: "Отказ CLARK" }, { projectName: "Чужой" },
    { requestId: "old" }, { workspaceId: "other" }, { state: "ready" }, { clearedCount: -1 },
    { inputBlocked: ["Проект/Не запрошено"] }, { inputUnknown: null }]) {
    await assert.rejects(f.run(reply), /CLARK/u);
    assert.equal(f.files.size, 0);
    assert.ok(f.zone().blocked && f.zone().unknown);
    assert.equal(f.zone("Проект/Второе").unknown, true);
    assert.equal(f.zone("Сосед/Расчёт").unknown, false);
  }
});

test("a save completed during a project scan takes priority over its delayed reply", async () => {
  const f = projectFixture();
  await f.run(() => {
    publishInputZone(f.marker.workspaceId, path, "blocked");
    return { clearedCount: 1 };
  });
  assert.equal(f.zone().blocked, true);
  assert.equal(f.zone("Проект/Второе").message, "");
});
