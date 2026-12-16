import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { beginInputSave, rememberTaskCatalog } from "../src/services/savedInputService.js";
import { inputZoneFor } from "../src/services/taskFileZones.js";

const workspaceId = "24156243-7300-4201-a4ed-c9ec7ea26479";
const schemas = [
  ["general", "general.txt"], ["elements", "kvs.txt"], ["optional", "moves.txt"],
  ["external", "other.txt"], ["material", "general.txt", "input3XX/xapLibFMM"],
].map(([id, file, directory = "input3XX"]) => ({ id, config: { directory, file } }));
const model = { general: {}, elements: [], optional: null, external: {}, material: {} };
const sha = text => createHash("sha256").update(text).digest("hex");

function fixture({ marker = {}, path = ["Проект 1", "Задание"], reply = "ready", after = "completed", invalidateOnce = false } = {}) {
  const task = { name: "Задание" }, rootName = "clark.примеры";
  const storage = new Map([["clark.tasks.txt", "другой/пример"], ["clark.launch.json", "do not change"]]);
  if (marker) storage.set("clark.workspace.json", JSON.stringify({
    schemaVersion: 1, workspaceId, bindingState: "bound", rootName, savedInputVersion: 1, ...marker,
  }));
  const original = new Map(storage), requests = [], receipts = [];
  let header, base;
  const respond = state => {
    if (!state) return;
    storage.set(base + ".result.json", "\uFEFF" + JSON.stringify({
      ...header, state, message: "Тестовый отказ CLARK",
      ...(typeof state === "object" ? state : {}),
    }));
  };
  const root = {
    name: rootName, kind: "directory",
    async resolve(handle) { assert.equal(handle, task); return path; },
    async getFileHandle(name, { create } = {}) {
      if (!storage.has(name) && !create) throw new DOMException("missing", "NotFoundError");
      return {
        async getFile() {
          return { async text() {
            if (invalidateOnce && name.endsWith(".result.json")) {
              invalidateOnce = false;
              throw new DOMException("replaced", "NotReadableError");
            }
            return storage.get(name);
          } };
        },
        async createWritable() {
          let pending;
          return {
            async write(text) { pending = text; },
            async close() {
              storage.set(name, pending);
              if (name === base + ".written.json") {
                receipts.push(JSON.parse(pending));
                respond(after);
              }
            },
          };
        },
      };
    },
    async removeEntry(name) { storage.delete(name); },
  };
  rememberTaskCatalog(task, root);
  function openProtocol(uri) {
    const url = new URL(uri);
    assert.equal(url.host, "saved-input");
    assert.equal(url.protocol, "clark:");
    assert.deepEqual([...url.searchParams.keys()], ["workspace", "request"]);
    assert.equal(url.searchParams.get("workspace"), workspaceId);
    const requestId = url.searchParams.get("request");
    assert.match(requestId, /^[0-9a-f-]{36}$/u);
    header = { schemaVersion: 1, workspaceId, requestId };
    base = "clark.saved-input-" + requestId;
    requests.push(JSON.parse(storage.get(base + ".json")));
    respond(reply);
  }
  return {
    task, requests, receipts,
    begin: (timeoutMs = 0) => beginInputSave(task, schemas, model, { openProtocol, timeoutMs }),
    get header() { return header; },
    checkCleanup() { assert.deepEqual(storage, original); },
  };
}

test("one request precedes saving, then only closed input files with matching UTF-8 digests are reported", async () => {
  const f = fixture();
  const session = await f.begin();
  assert.deepEqual(f.requests, [{ ...f.header, taskPath: "Проект 1/Задание",
    files: ["general.txt", "kvs.txt", "_summary.txt"] }]);
  assert.deepEqual(f.receipts, []);
  const data = '{"name":"Данные"}\n', summary = "Сохранено редактором\n";
  session.record("general.txt", data);
  session.record("moves.txt", "skipped");
  session.record("xapLibFMM/other.txt", "ignored");
  session.record("_summary.txt", summary);
  await session.finish();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.receipts, [{ ...f.header, files: [
    { name: "general.txt", sha256: sha(data) }, { name: "_summary.txt", sha256: sha(summary) },
  ] }]);
  f.checkCleanup();
});

test("cancelled saves send an empty receipt and repeated saves have distinct requests", async () => {
  const f = fixture();
  for (let i = 0; i < 2; i++) {
    await (await f.begin()).finish();
    assert.deepEqual(f.receipts[i].files, []);
    f.checkCleanup();
  }
  assert.notEqual(f.requests[0].requestId, f.requests[1].requestId);
});

test("no invocation for unbound or old catalogs and no lookup of the currently browsed task", async () => {
  assert.equal(await beginInputSave({}, schemas, model), null);
  for (const marker of [null, { bindingState: "pending" }, { savedInputVersion: undefined }]) {
    const f = fixture({ marker });
    assert.equal(await f.begin(), null);
    assert.deepEqual(f.requests, []);
    f.checkCleanup();
  }
});

test("invalid binding and paths never reach the native handler", async () => {
  for (const options of [{ path: null }, { path: ["..", "Task"] }, { path: ["Project", "Task", "sub"] },
    { marker: { rootName: "another" } }]) {
    const f = fixture(options);
    await assert.rejects(f.begin(), /привязку/u);
    assert.deepEqual(f.requests, []);
    f.checkCleanup();
  }
});

test("denied, stale, premature and missing acknowledgments prevent saving", async () => {
  for (const reply of ["error", "completed", null, { state: "ready", requestId: "old" },
    { state: "ready", workspaceId: "other" }]) {
    const f = fixture({ reply });
    await assert.rejects(f.begin(), /CLARK/u);
    assert.deepEqual(f.receipts, []);
    f.checkCleanup();
  }
});

test("the ready reply alone cannot confirm the last write", async () => {
  for (const after of ["error", "ready", { state: "completed", requestId: "old" }]) {
    const f = fixture({ after });
    const session = await f.begin();
    session.record("kvs.txt", "");
    await assert.rejects(session.finish(), /CLARK/u);
    assert.deepEqual(f.receipts[0].files, [{ name: "kvs.txt", sha256: sha("") }]);
    f.checkCleanup();
  }
});

test("an atomic reply replacement during a browser read is retried", async () => {
  const f = fixture({ invalidateOnce: true });
  const session = await f.begin(2000);
  await session.finish();
  f.checkCleanup();
});

test("pre-write and post-write errors report actual marks, and successful writing alone cannot clear them", async () => {
  const zone = () => inputZoneFor(workspaceId, "Проект 1/Задание");
  const denied = fixture({ reply: { state: "error", inputZone: "blocked" } });
  await assert.rejects(denied.begin(), /CLARK/u);
  assert.equal(zone().blocked, true);
  assert.deepEqual(denied.receipts, []);
  denied.checkCleanup();
  for (const [state, inputZone] of [["completed", "clear"], ["error", "blocked"], ["completed", "blocked"],
    ["completed", "unknown"], ["completed", "clear"]]) {
    const f = fixture({ after: { state, inputZone } });
    const session = await f.begin();
    session.record("general.txt", "{}");
    const result = session.finish();
    if (state === "error") await assert.rejects(result, /CLARK/u);
    else await result;
    assert.equal(zone().blocked, inputZone !== "clear");
    assert.equal(zone().unknown, inputZone === "unknown");
    assert.equal(f.requests.length, 1);
    f.checkCleanup();
  }
});

test("missing or unrelated acknowledgments cannot clear a confirmed mark", async () => {
  const zone = () => inputZoneFor(workspaceId, "Проект 1/Задание");
  await (await fixture({ after: { state: "completed", inputZone: "blocked" } }).begin()).finish();
  for (const after of [null, { state: "completed", inputZone: "clear", workspaceId: "other" },
    { state: "completed", inputZone: "clear", requestId: "old" }]) {
    const f = fixture({ after });
    await assert.rejects((await f.begin()).finish(), /CLARK/u);
    assert.equal(zone().blocked, true);
    assert.equal(zone().unknown, true);
    f.checkCleanup();
  }
});
