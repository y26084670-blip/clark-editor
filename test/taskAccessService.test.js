import test from "node:test";
import assert from "node:assert/strict";
import { isProjectCatalog, listProjectCatalogs, pickProjectDisk, prepareCatalogBinding, readCatalogBindingResult,
  CATALOG_REQUEST_FILE, CATALOG_RESULT_FILE } from "../src/services/taskAccessService.js";

function disk() {
  const files = new Map();
  return { name: "Диск Д", files, async getFileHandle(name, options) {
    if (!files.has(name) && !options?.create) throw new DOMException("missing", "NotFoundError");
    return { getFile: async () => new Blob([files.get(name)]), createWritable: async () => {
      let pending; return { write: async value => { pending = value; }, close: async () => files.set(name, pending), abort: async () => {} };
    } };
  } };
}
const catalogs = [{ name: "clark.projects" }, { name: "Clark.Расчёты" }];
test("catalog mask is case-insensitive, excludes only clark.app and unsafe path components", async () => {
  for (const name of ["clark.projects", "CLARK.Tests", "clark.app2", "clark.Расчёты"]) assert.ok(isProjectCatalog(name));
  for (const name of ["clark.app", "CLARK.APP", "clark.", "xclark.projects", "clark.x/../x", "clark.x\\y", "clark.x:", "clark.x ", "clark.x."]) assert.equal(isProjectCatalog(name), false, name);
  const dir = { async *entries() { for (const name of ["clark.10", "clark.2", "clark.app", "служебный"]) yield [name, { kind: "directory" }]; yield ["clark.file", { kind: "file" }]; } };
  assert.deepEqual((await listProjectCatalogs(dir)).map(item => item.name), ["clark.2", "clark.10"]);
});
test("disk selection still lists projects when the solver is absent or inaccessible", async () => {
  for (const [failure, state] of [["NotFoundError", "missing"], ["NotAllowedError", "error"]]) {
    const root = {
      async *entries() { yield ["clark.projects", { kind: "directory" }]; },
      async getDirectoryHandle(name) {
        assert.equal(name, "clark.app");
        throw new DOMException("unavailable", failure);
      },
    };
    const selection = await pickProjectDisk({ isSecureContext: true, showDirectoryPicker: async () => root });
    assert.equal(selection.handle, root);
    assert.equal(selection.localSolver.state, state);
    assert.deepEqual(selection.catalogs.map(catalog => catalog.name), ["clark.projects"]);
  }
});
test("reopening a saved disk requests access on click and rescans it without a picker", async () => {
  const browser = { isSecureContext: true, showDirectoryPicker: () => assert.fail("Unexpected picker") };
  let allowed = false, scanned = 0;
  const saved = {
    name: "D:", kind: "directory",
    async requestPermission(options) {
      assert.deepEqual(options, { mode: "readwrite" });
      return allowed ? "granted" : "denied";
    },
    async *entries() {
      if (++scanned > 1) yield ["clark.projects", { kind: "directory" }];
    },
    async getDirectoryHandle() { throw new DOMException("missing", "NotFoundError"); },
  };
  await assert.rejects(pickProjectDisk(browser, saved), { name: "NotAllowedError" });
  assert.equal(scanned, 0);
  allowed = true;
  const first = await pickProjectDisk(browser, saved);
  assert.equal(first.handle, saved);
  assert.deepEqual(first.catalogs, []);
  assert.equal(first.localSolver.state, "missing");
  assert.deepEqual((await pickProjectDisk(browser, saved)).catalogs.map(c => c.name), ["clark.projects"]);
  saved.entries = async function* () { throw new DOMException("unplugged", "NotFoundError"); };
  await assert.rejects(pickProjectDisk(browser, saved), { name: "NotFoundError" });
});
test("one request requires the selected disk's app and never rewrites child markers", async () => {
  const root = disk();
  const request = await prepareCatalogBinding(root, catalogs);
  assert.deepEqual([...root.files.keys()], [CATALOG_REQUEST_FILE]);
  const saved = JSON.parse(root.files.get(CATALOG_REQUEST_FILE));
  assert.equal(saved.requireLocalApp, true);
  assert.equal(saved.requestId, request.requestId);
  assert.equal(saved.catalogs.length, 2);
  assert.notEqual(saved.catalogs[0].workspaceId, saved.catalogs[1].workspaceId);
  assert.equal(new URL(request.uri).host, "bind-catalogs");
  assert.equal(new URL(request.uri).searchParams.get("name"), root.name);
  const again = await prepareCatalogBinding(root, catalogs);
  assert.notEqual(again.requestId, request.requestId);
  for (const bad of [[], [{ name: "clark.app" }], [{ name: "clark.a" }, { name: "CLARK.A" }]]) await assert.rejects(prepareCatalogBinding(root, bad));
});
test("binding displays the saved label instead of the Windows root separator", async () => {
  const root = { ...disk(), name: "\\" };
  const display = async label => new URL((await prepareCatalogBinding(root, catalogs, label)).uri).searchParams.get("name");
  assert.equal(await display(), "Диск с проектами");
  assert.equal(await display("Диск 2"), "Диск 2");
  assert.equal(await display("D: & работа"), "D: & работа");
});

test("confirmation matches the request, validates every catalog and reports partial errors", async () => {
  const root = disk(), request = await prepareCatalogBinding(root, catalogs);
  const put = result => root.files.set(CATALOG_RESULT_FILE, JSON.stringify(result));
  assert.equal(await readCatalogBindingResult(root, request), null);
  const complete = { schemaVersion: 1, requestId: request.requestId, state: "bound", catalogs: request.catalogs };
  put({ ...complete, requestId: crypto.randomUUID() }); assert.equal(await readCatalogBindingResult(root, request), null);
  put(complete); assert.deepEqual(await readCatalogBindingResult(root, request), complete);
  for (const value of [{ ...complete, catalogs: request.catalogs.slice(0, 1) }, { ...complete, catalogs: [request.catalogs[0], request.catalogs[0]] },
    { ...complete, catalogs: [{ ...request.catalogs[0], workspaceId: crypto.randomUUID() }] }, { ...complete, state: "pending" }]) {
    put(value); await assert.rejects(readCatalogBindingResult(root, request));
  }
  put({ ...complete, state: "error", catalogs: request.catalogs.slice(0, 1), message: "Отказано в доступе" });
  assert.equal((await readCatalogBindingResult(root, request)).catalogs.length, 1);
});
