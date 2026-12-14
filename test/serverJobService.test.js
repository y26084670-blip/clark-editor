import test from "node:test";
import assert from "node:assert/strict";
import { listServerJobs, serverRequest, submitServerJobs } from "../src/services/serverJobService.js";

function task(name, data = "1") {
  const input = {
    async *entries() {
      for (const path of ["general.txt", "conrab.txt"]) yield [path, { kind: "file", getFile: () => new Blob([data]) }];
    },
  };
  const rootHandle = { name: "clark.tasks", getDirectoryHandle: async part => part === "input3XX" ? input : rootHandle };
  return { rootHandle, enabled: true, taskPath: "P/" + name };
}

function server(t, handle) {
  const original = globalThis.fetch;
  globalThis.fetch = handle;
  t.after(() => { globalThis.fetch = original; });
}

function accepted(id, clientId) {
  return Response.json({ id, clientId, status: "QUEUED" });
}

test("only enabled tasks are posted as independent multipart requests in list order", async t => {
  const names = [];
  server(t, async (path, options) => {
    assert.equal(path, "/api/jobs");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.get("X-Clark-Request"), "1");
    assert.equal(options.headers.has("X-Clark-Context"), false);
    assert.equal(options.headers.has("content-type"), false);
    const manifest = JSON.parse(options.body.get("manifest"));
    const files = options.body.getAll("files");
    names.push(manifest.name);
    assert.equal(files.length, 2);
    assert.deepEqual(files.map(f => f.name), ["0.bin", "1.bin"]);
    assert.deepEqual(manifest.files.map(f => f.path), ["input3XX/conrab.txt", "input3XX/general.txt"]);
    assert.equal(await files[0].text(), "1");
    assert.match(manifest.files[0].sha256, /^[a-f0-9]{64}$/);
    return accepted(names.length, manifest.clientId);
  });
  const result = await submitServerJobs([task("Куб"), { enabled: false }, task("Поле")]);
  assert.match(result, /2/);
  assert.deepEqual(names, ["Куб", "Поле"]);
  await assert.rejects(submitServerJobs([]), /Включите/);
});

test("retry preserves clientId after a lost response and skips the confirmed part of a group", async t => {
  const requests = [];
  server(t, async (_path, { body }) => {
    const { name, clientId } = JSON.parse(body.get("manifest"));
    requests.push({ name, clientId });
    if (requests.length === 2) throw new TypeError("разрыв связи");
    return accepted(requests.length, clientId);
  });
  const entries = [task("A"), task("B")];
  await assert.rejects(submitServerJobs(entries), /1 из 2.*разрыв связи/);
  await submitServerJobs(entries);
  assert.deepEqual(requests.map(r => r.name), ["A", "B", "B"]);
  assert.equal(requests[1].clientId, requests[2].clientId);
  await submitServerJobs(entries);
  assert.notEqual(requests[0].clientId, requests[3].clientId);
  assert.notEqual(requests[1].clientId, requests[4].clientId);
});

test("an edited task starts a new submission after a partial failure", async t => {
  const ids = [];
  server(t, async (_path, { body }) => {
    const { clientId } = JSON.parse(body.get("manifest"));
    ids.push(clientId);
    if (ids.length === 1) return Response.json({ message: "нет места" }, { status: 507 });
    return accepted("ok", clientId);
  });
  await assert.rejects(submitServerJobs([task("changed")]), /0 из 1.*нет места/);
  await submitServerJobs([task("changed", "2")]);
  assert.notEqual(ids[0], ids[1]);
});

test("a new lesson or domain login never inherits a workstation's partial upload", async t => {
  const first = "A".repeat(64), next = "B".repeat(64);
  const requests = [];
  server(t, async (path, { headers, body }) => {
    const context = headers.get("X-Clark-Context");
    if (!body) {
      assert.equal(path, "/api/jobs?limit=50&offset=50");
      assert.equal(context, first);
      return Response.json([]);
    }
    const { name, clientId } = JSON.parse(body.get("manifest"));
    requests.push({ context, name, clientId });
    if (requests.length === 2) throw new TypeError("разрыв связи");
    return accepted(requests.length, clientId);
  });
  await listServerJobs({ limit: 50, offset: 50, stationContext: first });
  const entries = [task("Lesson-A"), task("Lesson-B")];
  await assert.rejects(submitServerJobs(entries, { stationContext: first }), /1 из 2/);
  assert.match(await submitServerJobs(entries, { stationContext: next }), /Расчёты рабочего места/);
  assert.match(await submitServerJobs(entries), /Мои серверные расчёты/);
  await submitServerJobs(entries, { stationContext: first });
  assert.deepEqual(requests.map(r => r.context), [first, first, next, next, null, null, first]);
  assert.deepEqual(requests.map(r => r.name), ["Lesson-A", "Lesson-B", "Lesson-A", "Lesson-B", "Lesson-A", "Lesson-B", "Lesson-B"]);
  assert.equal(new Set(requests.map(r => r.clientId)).size, 6);
  assert.equal(requests[1].clientId, requests[6].clientId);
});

test("a capability change interrupts a running submission without sending the next job", async t => {
  const controller = new AbortController();
  let count = 0;
  server(t, async (_path, { signal }) => {
    assert.equal(signal, controller.signal);
    count++;
    controller.abort(new Error("Занятие изменилось"));
    return accepted("job");
  });
  await assert.rejects(submitServerJobs([task("First"), task("Next")], {
    stationContext: "C".repeat(64), signal: controller.signal,
  }), /Занятие изменилось/);
  assert.equal(count, 1);
});

test("a stale workstation gets no retry prompt, ordinary 409 conflicts keep their reason", async t => {
  const options = { stationContext: "9".repeat(64) };
  let conflict = { code: "context_changed", message: "Рабочее место или занятие изменилось." };
  server(t, async () => Response.json(conflict, { status: 409 }));
  await assert.rejects(listServerJobs(options), { status: 409, contextChanged: true });
  await assert.rejects(submitServerJobs([task("Stale")], options), { message: conflict.message, contextChanged: true });
  conflict = { message: "Задание изменено." };
  await assert.rejects(listServerJobs(options), { status: 409, contextChanged: false });
  await assert.rejects(submitServerJobs([task("Conflict")], options), /Задание изменено. Повторите отправку/);
});

test("a removed workstation immediately loses queue access without a domain login prompt", async t => {
  const options = { stationContext: "6".repeat(64) };
  server(t, async () => new Response(null, { status: 401 }));
  await assert.rejects(listServerJobs(options), { contextChanged: true, message: "Рабочее место не определено." });
  await assert.rejects(listServerJobs(), { contextChanged: false, message: "Требуется вход в домен Windows." });
});

test("session retry after a reload reuses the saved ID", async t => {
  const values = new Map(), previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: key => values.get(key), setItem: (key, id) => values.set(key, id), removeItem: key => values.delete(key),
  } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "sessionStorage", previous); else delete globalThis.sessionStorage; });
  const ids = [];
  server(t, async (_path, { body }) => {
    const { clientId } = JSON.parse(body.get("manifest"));
    ids.push(clientId);
    if (ids.length === 1) return new Response("<html>", { status: 200 });
    return accepted("ok", clientId);
  });
  const entries = [task("restore")];
  await assert.rejects(submitServerJobs(entries), /0 из 1/);
  assert.equal(values.size, 1);
  const reloaded = await import("../src/services/serverJobService.js?reload");
  await reloaded.submitServerJobs(entries);
  assert.equal(values.size, 0);
  assert.equal(ids[0], ids[1]);
});

test("server calls stay on the jobs API, validate list shape and propagate auth failure", async t => {
  const signal = new AbortController().signal;
  server(t, async (path, options) => {
    assert.equal(options.signal, signal);
    if (path === "/api/jobs?limit=5&offset=2") return Response.json([{ id: "J" }]);
    if (path.endsWith("offset=12")) return Response.json({});
    return new Response(null, { status: 403 });
  });
  assert.deepEqual(await listServerJobs({ limit: 5, offset: 2, signal }), [{ id: "J" }]);
  await assert.rejects(listServerJobs({ signal }), /Нет доступа/);
  await assert.rejects(listServerJobs({ offset: 12, signal }), /список/);
  await assert.rejects(serverRequest("https://remote.test/api/jobs"), /Неизвестный адрес/);
  await assert.rejects(serverRequest("/api/jobs/../admin"), /Неизвестный адрес/);
});
