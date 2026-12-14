import test from "node:test";
import assert from "node:assert/strict";
import { readDeployment, readServerCapabilities } from "../src/services/serverCapabilities.js";
import { canOpenTaskList, canSubmitToServer } from "../src/services/solverAvailability.js";

test("Internet builds cannot enable remote jobs even with the solver installed", async () => {
  let count = 0;
  const deployment = await readDeployment(async path => {
    assert.equal(path, "/clark-editor/clark-deployment.json");
    return Response.json({ deployment: "internet", solverInstalled: true });
  }, "/clark-editor/");
  const reply = await readServerCapabilities(deployment, () => { count++; });
  assert.equal(count, 0);
  assert.equal(canSubmitToServer(reply), false);
  assert.equal(canOpenTaskList({ state: "ready" }, reply), true);
});

test("A static fallback, bad JSON and loss of connection do not imply an absent solver", async () => {
  for (const fetcher of [async () => new Response("<html/>"), async () => Response.json({}),
    async () => { throw Error("offline"); }]) {
    const reply = await readServerCapabilities("lan", fetcher);
    assert.equal(reply.apiAvailable, false);
    assert.equal(reply.solverInstalled, null);
    assert.equal(canSubmitToServer(reply), false);
    assert.equal(canOpenTaskList({ state: "ready" }, reply), true);
  }
});

test("LAN permission, availability and existing results are independent", async () => {
  const full = { deployment: "lan", solverInstalled: true, solverAvailable: true, solverVersion: "2.01.06",
    queueAvailable: true, serverCalculationEnabled: true, authorized: true, canSubmit: true, readyCount: 3 };
  for (const key of ["solverInstalled","solverAvailable","queueAvailable","serverCalculationEnabled","authorized","canSubmit",null]) {
    const response = await readServerCapabilities("lan", async () => Response.json(key ? { ...full, [key]: false } : full));
    assert.equal(canSubmitToServer(response), key === null);
    assert.equal(response.readyCount, key === "authorized" ? 0 : 3);
  }
});

test("anonymous LAN access preserves local launch and public status without exposing the queue", async () => {
  const calls = [];
  const result = await readServerCapabilities("lan", async (path, options) => {
    calls.push([path, options.mode, options.credentials, options.redirect]);
    return Response.json({ deployment: "lan", solverInstalled: true, solverAvailable: true,
      solverVersion: "2.01.06", queueAvailable: true, serverCalculationEnabled: true,
      authorized: false, canSubmit: true, readyCount: 7 });
  });
  assert.deepEqual(calls, [["/api/capabilities", "same-origin", "same-origin", "error"]]);
  assert.equal(result.apiAvailable, true);
  assert.equal(result.solverVersion, "2.01.06");
  assert.equal(result.solverAvailable, true);
  assert.equal(result.queueAvailable, true);
  assert.equal(result.readyCount, 0);
  assert.equal(canSubmitToServer(result), false);
  assert.equal(canOpenTaskList({ state: "ready" }, result), true);
  assert.equal(canOpenTaskList({ state: "missing" }, result), false);
});
