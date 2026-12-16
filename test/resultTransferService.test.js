import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { receiveServerResult } from "../src/services/resultTransferService.js";

function disk(name = "clark.tasks") {
  const children = new Map();
  const missing = () => { throw new DOMException("Нет файла", "NotFoundError"); };
  return {
    children, name, kind: "directory",
    async *entries() { yield* children; },
    async getDirectoryHandle(key, options) {
      if (!children.has(key) && options?.create) children.set(key, disk(key));
      return children.get(key) ?? missing();
    },
    async getFileHandle(key, options) {
      if (!children.has(key) && options?.create) {
        const handle = {
          name: key, kind: "file", file: new File([], key, { lastModified: 1 }),
          async getFile() { return this.file; },
          async createWritable() {
            const chunks = [];
            return {
              write: async chunk => { chunks.push(chunk); },
              close: async () => { handle.file = new File(chunks, key, { lastModified: handle.file.lastModified + 1 }); },
              abort: async () => {},
            };
          },
        };
        children.set(key, handle);
      }
      return children.get(key) ?? missing();
    },
  };
}

function fixture(t, status = "COMPLETED") {
  const job = { name: "Катушка", id: "1234abcd".repeat(4), status };
  const labels = ["output3XX/_summary_out.txt", "input3XX/general.txt", "input3XX/conrab.txt", "output3XX/sub/chunk.h5"];
  const values = [`STATUS = ${status}`, "hello", "world", "1234567890"];
  const files = values.map((value, i) => ({ path: labels[i], size: Buffer.byteLength(value),
    sha256: createHash("sha256").update(value).digest("hex") }));
  const state = { job, values, files, catalog: disk(), calls: [], contexts: [], badReceipt: false };
  const original = globalThis.fetch;
  globalThis.fetch = async (path, options) => {
    assert.equal(options.headers.get("X-Clark-Request"), "1");
    state.contexts.push(options.headers.get("X-Clark-Context"));
    assert.ok(path.startsWith("/api/jobs/" + job.id + "/"));
    const action = path.split("/").at(-1);
    state.calls.push(action);
    if (action === "manifest") return Response.json({ id: job.id, status, files });
    if (action === "receipt") {
      assert.equal(options.method, "POST");
      return new Response(null, { status: state.badReceipt ? 503 : 204 });
    }
    const value = values[Number(action)];
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of Buffer.from(value)) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const response = new Response(stream);
    response.arrayBuffer = () => { throw new Error("Streaming is required"); };
    return response;
  };
  t.after(() => { globalThis.fetch = original; });
  state.receive = options => receiveServerResult(job, state.catalog, options);
  state.copies = () => state.catalog.children.get("Серверные расчёты").children;
  return state;
}

for (const status of ["COMPLETED", "FAILED", "TERMINATED"]) {
  test("download " + status + " with summary last, digest checked and independent repeat", async t => {
    const f = fixture(t, status);
    f.job.name = "В".repeat(150) + "/..";
    const first = await f.receive();
    assert.equal(first.warning, "");
    assert.deepEqual(f.calls, ["manifest", "1", "2", "3", "0", "receipt"]);
    assert.ok(f.contexts.every(context => context === null));
    assert.equal(first.path.split("/")[1].length, 120);
    const copy = [...f.copies().values()][0];
    const output = copy.children.get("output3XX");
    assert.equal(await output.children.get("_summary_out.txt").file.text(), "STATUS = " + status);
    assert.equal(await output.children.get("sub").children.get("chunk.h5").file.text(), "1234567890");
    f.job.receivedAt = "2026-12-01T04:05:06Z";
    const second = await f.receive();
    assert.notEqual(first.path, second.path);
    assert.equal(f.copies().size, 2);
  });
}

const run = "run-20261216-210000-1234abcd";
function omFixture(t, status) {
  const f = fixture(t, status);
  f.job.calculationType = "modelica";
  for (const [file, value] of [
    ["latest.json", JSON.stringify({ schema: 1, directory: run })],
    [run + "/run.json", '{"complete":true}'],
    [run + "/client-success.json", '{"complete":true}'],
    [run + "/results.json", JSON.stringify({ dataFile: "results.tsv", fieldRunId: run })],
    [run + "/iterations.tsv", "steps"],
    [run + "/dynamic-probes.tsv", "probes"],
    [run + "/report.html", "report"],
    [run + "/results.tsv", "t\ti\n0\t1\n"],
  ]) {
    f.values.push(value);
    f.files.push({ path: "outputOM/" + file, size: Buffer.byteLength(value),
      sha256: createHash("sha256").update(value).digest("hex") });
  }
  return f;
}

test("OM delivery preserves the field run ID and publishes latest.json and the summary after the checked data", async t => {
  const f = omFixture(t);
  const saved = f.values.at(-1);
  f.values[f.values.length - 1] = "damaged";
  await assert.rejects(f.receive, /контрольная сумма/);
  const copy = [...f.copies().values()][0], om = copy.children.get("outputOM");
  assert.equal(om.children.has("latest.json"), false);
  assert.equal(copy.children.get("output3XX").children.has("_summary_out.txt"), false);
  f.calls.length = 0;
  f.values[f.values.length - 1] = saved;
  await f.receive();
  assert.deepEqual(f.calls, ["manifest", "11", "4", "0", "receipt"]);
  const pointer = JSON.parse(await om.children.get("latest.json").file.text());
  const contents = om.children.get(pointer.directory).children;
  const channels = JSON.parse(await contents.get("results.json").file.text());
  assert.equal(channels.fieldRunId, run);
  assert.equal(await contents.get(channels.dataFile).file.text(), saved);
  assert.equal(await contents.get("dynamic-probes.tsv").file.text(), "probes");
});

test("OM files are accepted only from a single complete OM run, never from direct jobs", async t => {
  const f = omFixture(t);
  f.job.calculationType = "solver";
  await assert.rejects(f.receive, /Недопустимый/);
  f.job.calculationType = "modelica";
  const output = f.files.at(-1);
  for (const path of ["session.bin", "tasks.txt", "ready.txt", "processes.log", "nested/table.tsv",
    "../other.tsv", "client.exe", "wrong.json", "old.html", "bad..name.tsv"]) {
    output.path = `outputOM/${run}/${path}`;
    await assert.rejects(f.receive);
  }
  output.path = "outputOM/run-20261216-210000-abcd1234/results.tsv";
  await assert.rejects(f.receive, /каталог/);
  f.files.pop();
  await assert.rejects(f.receive, /неполные/);
  assert.equal(f.catalog.children.size, 0);
});

test("failed OM jobs can deliver diagnostics, without incomplete channels", async t => {
  const failed = omFixture(t, "FAILED");
  await assert.rejects(failed.receive, /Недопустимый/);
  assert.equal(failed.catalog.children.size, 0);
  failed.files.splice(4);
  assert.equal((await failed.receive()).warning, "");
  assert.deepEqual(failed.calls, ["manifest", "manifest", "1", "2", "3", "0", "receipt"]);
});

test("manifest, all result files and receipt carry the same lesson context", async t => {
  const f = fixture(t);
  const stationContext = "FA".repeat(32);
  const result = await f.receive({ stationContext });
  assert.equal(result.warning, "");
  assert.deepEqual(f.calls, ["manifest", "1", "2", "3", "0", "receipt"]);
  assert.deepEqual(f.contexts, f.calls.map(() => stationContext));
});

test("a lesson change during a file transfer prevents further files and the receipt", async t => {
  const f = fixture(t);
  const controller = new AbortController();
  const fetchResult = globalThis.fetch;
  globalThis.fetch = async (path, options) => {
    assert.equal(options.signal, controller.signal);
    const response = await fetchResult(path, options);
    if (path.endsWith("/files/1")) controller.abort(new Error("Занятие изменилось"));
    return response;
  };
  await assert.rejects(f.receive({ stationContext: "1".repeat(64), signal: controller.signal }), /Занятие изменилось/);
  assert.deepEqual(f.calls, ["manifest", "1"]);
  const copy = [...f.copies().values()][0];
  assert.ok(!copy.children.has("output3XX"));
});

test("a stale context reported by the server interrupts downloads even at receipt time", async t => {
  const f = fixture(t);
  const fetchResult = globalThis.fetch;
  globalThis.fetch = async (path, options) => path.endsWith("/receipt")
    ? Response.json({ code: "context_changed", message: "Занятие изменилось" }, { status: 409 })
    : fetchResult(path, options);
  await assert.rejects(f.receive({ stationContext: "B".repeat(64) }),
    { status: 409, contextChanged: true, message: "Занятие изменилось" });
  assert.deepEqual(f.calls, ["manifest", "1", "2", "3", "0"]);
});

test("mismatched hash leaves no summary and sends no receipt, retry verifies earlier files", async t => {
  const f = fixture(t);
  f.values[3] = "1234567891";
  await assert.rejects(f.receive, /контрольная сумма/);
  assert.deepEqual(f.calls, ["manifest", "1", "2", "3"]);
  const copy = [...f.copies().values()][0];
  assert.ok(!copy.children.get("output3XX").children.has("_summary_out.txt"));
  f.calls.length = 0;
  f.values[3] = "1234567890";
  await f.receive();
  assert.deepEqual(f.calls, ["manifest", "3", "0", "receipt"]);
  assert.equal(f.copies().size, 1);
});

test("a modified local input is left untouched and retried into a new copy", async t => {
  const f = fixture(t);
  f.values[0] = "";
  await assert.rejects(f.receive, /контрольная сумма/);
  const old = [...f.copies().values()][0];
  const changed = old.children.get("input3XX").children.get("general.txt");
  changed.file = new File(["edits"], "general.txt");
  f.values[0] = "STATUS = COMPLETED";
  await f.receive();
  assert.equal(f.copies().size, 2);
  assert.equal(await changed.file.text(), "edits");
});

test("a lost receipt acknowledges a verified copy on retry without re-downloading", async t => {
  const f = fixture(t);
  f.badReceipt = true;
  const first = await f.receive();
  assert.match(first.warning, /сохранены/);
  f.badReceipt = false;
  f.calls.length = 0;
  const next = await f.receive();
  assert.equal(next.path, first.path);
  assert.deepEqual(f.calls, ["manifest", "receipt"]);
});

test("reject path traversal, duplicate files, untrusted roots and invalid job IDs before writing", async t => {
  const f = fixture(t);
  for (const path of ["output3XX/../u", "C:/file", "input3XX/general.TXT", "output3XX/a.cmd", "logs/secret.txt"]) {
    f.files[3].path = path;
    await assert.rejects(f.receive);
    assert.equal(f.catalog.children.size, 0);
  }
  f.job.id = "../bad";
  await assert.rejects(f.receive, /не доступен/);
  assert.equal(f.catalog.children.size, 0);
});

test("permission failure does not issue any requests", async t => {
  const f = fixture(t);
  f.catalog.queryPermission = async () => "prompt";
  f.catalog.requestPermission = async () => "denied";
  await assert.rejects(f.receive, /Разрешите запись/);
  assert.deepEqual(f.calls, []);
});
