import test from "node:test";
import assert from "node:assert/strict";
import { canOpenTaskList, canSubmitToServer, inspectLocalSolver, localLaunchRestriction } from "../src/services/solverAvailability.js";
import { solverFiles } from "./browser/solverFixture.js";

function disk(files, failure) {
  function directory(path) {
    return {
      async getDirectoryHandle(name, options) {
        assert.ok(!options?.create);
        if (failure) throw new DOMException("unavailable", failure);
        const next = path + name + "/";
        if (!Object.keys(files).some(key => ("clark.app/" + key).startsWith(next))) {
          throw new DOMException("missing directory", "NotFoundError");
        }
        return directory(next);
      },
      async getFileHandle(name, options) {
        assert.ok(!options?.create);
        const key = (path + name).slice("clark.app/".length);
        if (!Object.hasOwn(files, key)) throw new DOMException("missing file", "NotFoundError");
        return { getFile: async () => new Blob([files[key]]) };
      },
    };
  }
  return directory("");
}

test("the selected disk identifies a local installation before any native binding", async () => {
  const result = await inspectLocalSolver(disk(solverFiles));
  assert.equal(result.state, "ready");
  assert.equal(result.version, "2.01.06");
});

test("a missing installation, an incomplete package and denied access remain distinct", async () => {
  assert.equal((await inspectLocalSolver(disk({}))).state, "missing");
  assert.equal((await inspectLocalSolver(disk(solverFiles, "NotAllowedError"))).state, "error");
  for (const omitted of Object.keys(solverFiles)) {
    const files = { ...solverFiles };
    delete files[omitted];
    assert.equal((await inspectLocalSolver(disk(files))).state, "incomplete", omitted);
  }
  for (const [key, data] of [["version.json", "{}"], ["config/runtime.json", "not JSON"]]) {
    const files = { ...solverFiles, [key]: data };
    assert.equal((await inspectLocalSolver(disk(files))).state, "incomplete", key);
  }
});

test("editing a LAN list is independent of permission and readiness to submit", () => {
  const lan = { deployment: "lan", solverInstalled: true, solverAvailable: true,
    queueAvailable: true, serverCalculationEnabled: true, canSubmit: true };
  assert.equal(canSubmitToServer(lan), true);
  for (const local of ["ready", "missing", "incomplete", "error"]) {
    assert.equal(canOpenTaskList({ state: local }, lan), true);
    for (const change of [{ apiAvailable: false }, { authorized: false }, { solverInstalled: false }, { solverAvailable: false },
      { queueAvailable: false }, { canSubmit: false }, { serverCalculationEnabled: false }]) {
      const server = { ...lan, ...change };
      assert.equal(canSubmitToServer(server), false, JSON.stringify(change));
      assert.equal(canOpenTaskList({ state: local }, server), true);
    }
    for (const server of [null, { ...lan, deployment: "internet" }, { deployment: null }]) {
      assert.equal(canOpenTaskList({ state: local }, server), local === "ready");
      assert.equal(canSubmitToServer(server), false);
    }
  }
});

test("only the host routes all calculations through the queue and keeps local import", () => {
  const host = { deployment: "lan", isServerHost: true, solverInstalled: true, solverAvailable: true,
    queueAvailable: true, serverCalculationEnabled: true, canSubmit: true };
  assert.equal(canSubmitToServer(host), true);
  for (const action of ["solver", "modelica", "circuit"]) {
    assert.ok(localLaunchRestriction(null, action));
    assert.ok(localLaunchRestriction(host, action));
    assert.ok(localLaunchRestriction({ ...host, queueAvailable: false }, action));
    assert.equal(localLaunchRestriction({ ...host, isServerHost: false }, action), "");
    assert.equal(localLaunchRestriction({ deployment: "internet" }, action), "");
  }
  assert.equal(localLaunchRestriction(host, "import"), "");
  assert.equal(localLaunchRestriction({ ...host, queueAvailable: false }, "import"), "");
});

test("the queue accepts only supported calculations, never local file operations", () => {
  const server = { deployment: "lan", solverInstalled: true, solverAvailable: true,
    queueAvailable: true, serverCalculationEnabled: true, canSubmit: true };
  assert.equal(canSubmitToServer(server, "solver"), true);
  for (const omAvailable of [undefined, false, "true", 1]) {
    assert.equal(canSubmitToServer({ ...server, omAvailable }, "modelica"), false);
  }
  const om = { ...server, omAvailable: true };
  for (const action of ["solver", "modelica"]) {
    assert.equal(canSubmitToServer(om, action), true);
    assert.equal(canSubmitToServer({ ...om, queueAvailable: false }, action), false);
    assert.equal(canSubmitToServer({ ...om, canSubmit: false }, action), false);
  }
  for (const action of ["import", "other"]) assert.equal(canSubmitToServer(om, action), false);
});
