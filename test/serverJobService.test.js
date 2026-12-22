import test from "node:test";
import assert from "node:assert/strict";
import { deleteMonitoredJobs, listMonitoredJobs, listServerJobs, readMonitorIterations, readMonitorLog,
  serverRequest, submitServerJobs } from "../src/services/serverJobService.js";

function task(name, data = "1", extra = {}) {
  const input = {
    async *entries() {
      for (const [path, value] of Object.entries({ "general.txt": data, "conrab.txt": data, ...extra })) {
        yield [path, { kind: "file", getFile: () => new Blob([value]) }];
      }
    },
  };
  const rootHandle = { name: "clark.tasks", getDirectoryHandle: async part => part === "input3XX" ? input : rootHandle };
  return { rootHandle, enabled: true, taskPath: "P/" + name };
}

const omOptions = { calculationType: "modelica", omAvailable: true, omModels: ["circuit"] };
function omTask(name, model = "circuit", extra = {}) {
  return task(name, "1", {
    "general.txt": '{"doubleFloat":true}', "data.json": "{}", "coupling.json": "{}",
    "om-client.json": JSON.stringify({ schema: "clark-om-client/1", model, dataFile: "data.json", couplingFile: "coupling.json" }),
    ...extra,
  });
}

function server(t, handle) {
  const original = globalThis.fetch;
  globalThis.fetch = handle;
  t.after(() => { globalThis.fetch = original; });
}

function accepted(id, clientId) {
  return Response.json({ id, clientId, status: "QUEUED" });
}

test("privileged requests use a separate header and carry only IDs, never paths", async t => {
  const adminKey = "A".repeat(64), stationContext = "B".repeat(64), id = "c".repeat(32);
  const options = { adminKey, stationContext };
  const paths = [];
  server(t, async (path, request) => {
    paths.push(path);
    assert.equal(request.headers.get("X-Clark-Context"), stationContext);
    assert.equal(request.headers.get("X-Clark-Request"), "1");
    assert.equal(request.headers.get("X-Clark-Admin"), path.startsWith("/api/jobs/monitor") ? adminKey : null);
    assert.equal(request.redirect, "error");
    if (path.endsWith("/delete")) {
      assert.equal(request.method, "POST");
      assert.equal(request.referrerPolicy, "same-origin");
      assert.deepEqual(JSON.parse(request.body), { ids: [id] });
    }
    return Response.json([]);
  });
  await listMonitoredJobs(options);
  await readMonitorLog({ ...options, id });
  await readMonitorLog({ ...options, id, offset: 0 });
  await readMonitorIterations({ ...options, id, path: "../other", source: "log" });
  await readMonitorIterations({ ...options, id, offset: 123 });
  await deleteMonitoredJobs({ ...options, ids: [id] });
  await listServerJobs(options);
  await assert.rejects(listMonitoredJobs({ ...options, adminKey: "bad" }));
  await assert.rejects(readMonitorLog({ ...options, id: "../other" }));
  await assert.rejects(readMonitorIterations({ ...options, id: "../other" }));
  await assert.rejects(readMonitorIterations({ ...options, id, adminKey: "" }));
  await assert.rejects(readMonitorIterations({ ...options, id, stationContext: null }));
  await assert.rejects(readMonitorIterations({ ...options, id, offset: -1 }));
  await assert.rejects(readMonitorLog({ ...options, id, offset: 1.5 }));
  await assert.rejects(deleteMonitoredJobs({ ...options, ids: [id, id] }));
  assert.deepEqual(paths, ["/api/jobs/monitor?offset=0&limit=50", "/api/jobs/monitor/" + id + "/log",
    "/api/jobs/monitor/" + id + "/log?offset=0", "/api/jobs/monitor/" + id + "/iterations",
    "/api/jobs/monitor/" + id + "/iterations?offset=123", "/api/jobs/monitor/delete", "/api/jobs?limit=100&offset=0"]);
});

test("iteration byte cursor and mixed-language log stay independent", async t => {
  const options = { adminKey: "E".repeat(64), stationContext: "D".repeat(64), id: "c".repeat(32) };
  const protocol = "Итерация 1\n", consoleText = "Решатель REAL32\r\n";
  const size = Buffer.byteLength(protocol);
  const requests = [];
  server(t, async path => {
    requests.push(path);
    if (path.endsWith("/log")) return Response.json({ text: consoleText, next: Buffer.byteLength(consoleText) });
    if (path.endsWith("/iterations")) return Response.json({ text: protocol, next: size });
    return Response.json({ text: "Итерация 100\n", next: size + Buffer.byteLength("Итерация 100\n") });
  });
  const start = await readMonitorIterations(options);
  assert.equal(start.text, protocol);
  assert.equal((await readMonitorLog(options)).text, consoleText);
  assert.equal((await readMonitorIterations({ ...options, offset: start.next })).text, "Итерация 100\n");
  assert.equal(requests[2], "/api/jobs/monitor/" + options.id + "/iterations?offset=" + size);
});

test("a rejected key locks the monitor but does not invalidate the user's workstation", async t => {
  const options = { adminKey: "A".repeat(64), stationContext: "D".repeat(64) };
  let changed = false;
  server(t, async () => Response.json({ code: changed ? "context_changed" : "monitor_denied" },
    { status: changed ? 409 : 403 }));
  await assert.rejects(listMonitoredJobs(options), e => e.status === 403 && !e.contextChanged);
  changed = true;
  await assert.rejects(listMonitoredJobs(options), e => e.status === 409 && e.contextChanged);
});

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
    assert.equal(manifest.calculationType, "solver");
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

test("mixed and invalid selections are diagnosed together before the first POST", async t => {
  let requests = 0;
  server(t, () => { requests++; });
  const direct = task("direct"), om = omTask("joint");
  await assert.rejects(submitServerJobs([direct, om]), /P\/joint/);
  await assert.rejects(submitServerJobs([om, direct, omTask("missing", "dynamic"),
    omTask("single", "circuit", { "general.txt": '{"doubleFloat":false}' })], omOptions),
  /P\/direct.*P\/missing.*dynamic.*P\/single.*REAL64/s);
  for (const bad of [{ omAvailable: undefined }, { omAvailable: "true" }, { omModels: [] }, { calculationType: "import" }]) {
    await assert.rejects(submitServerJobs([om], { ...omOptions, ...bad }));
  }
  assert.equal(requests, 0);
});

test("each OM job is queued separately in order via the OM endpoint, even after response loss", async t => {
  const sent = [], stationContext = "F".repeat(64);
  server(t, (path, { body, headers }) => {
    const manifest = JSON.parse(body.get("manifest"));
    sent.push(manifest);
    assert.equal(path, "/api/jobs/modelica");
    assert.equal(headers.get("X-Clark-Context"), stationContext);
    assert.equal(manifest.calculationType, "modelica");
    if (sent.length === 2) throw new TypeError("разрыв связи");
    return Response.json({ id: sent.length, status: "QUEUED", calculationType: "modelica", clientId: manifest.clientId });
  });
  const entries = [omTask("one"), { ...task("direct"), enabled: false }, omTask("two")];
  const options = { ...omOptions, stationContext };
  await assert.rejects(submitServerJobs(entries, options), /1 из 2.*разрыв связи/);
  await submitServerJobs(entries, options);
  assert.deepEqual(sent.map(item => item.name), ["one", "two", "two"]);
  assert.equal(sent[1].clientId, sent[2].clientId);
  assert.notEqual(sent[0].clientId, sent[1].clientId);
});

test("server must acknowledge the requested OM type and the client never falls back to direct calculation", async t => {
  const calls = [];
  server(t, (path, { body }) => {
    calls.push(path);
    return accepted("old", JSON.parse(body.get("manifest")).clientId);
  });
  await assert.rejects(submitServerJobs([omTask("legacy")], omOptions), /не подтвердил/);
  assert.deepEqual(calls, ["/api/jobs/modelica"]);
});

test("a selector enabled after checking the list cannot enter the direct queue", async t => {
  let calls = 0;
  const changed = task("late");
  server(t, (_path, { body }) => {
    calls++;
    changed.rootHandle = omTask("late").rootHandle;
    return accepted("ok", JSON.parse(body.get("manifest")).clientId);
  });
  await assert.rejects(submitServerJobs([task("first"), changed]), /1 из 2.*P\/late.*ОМ-модель/);
  assert.equal(calls, 1);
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
