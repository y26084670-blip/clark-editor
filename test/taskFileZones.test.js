import assert from "node:assert/strict";
import test from "node:test";
import { inputZoneFor, publishInputZone, readInputZones } from "../src/services/taskFileZones.js";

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
