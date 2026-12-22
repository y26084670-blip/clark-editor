import test from "node:test";
import assert from "node:assert/strict";
import { readDeployment, readServerCapabilities, registrationPrompt, serverJobsTitle, stationLabel, workstationShortcut } from "../src/services/serverCapabilities.js";
import { canOpenTaskList, canSubmitToServer, localLaunchRestriction, serverSubmissionBlock } from "../src/services/solverAvailability.js";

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

test("pending deployment does not enable calculations or probe the LAN", async () => {
  const profile = await readDeployment(async () => { throw Error("offline"); });
  let requests = 0;
  const pending = await readServerCapabilities(profile, () => { requests++; });
  assert.equal(requests, 0);
  assert.ok(localLaunchRestriction(pending));
});

test("the server host is identified independently of station access and queue readiness", async () => {
  const base = { deployment: "lan", accessMode: "workstation", solverInstalled: true, isServerHost: true };
  const read = overrides => readServerCapabilities("lan", async () => Response.json({ ...base, ...overrides }));
  const host = await read({ authorized: false });
  assert.equal(host.isServerHost, true);
  assert.equal(host.station, null);
  assert.equal(canSubmitToServer(host), false);
  assert.ok(localLaunchRestriction(host));
  assert.equal(localLaunchRestriction(await read({ isServerHost: false })), "");
  assert.equal(localLaunchRestriction(await read({ accessMode: "domain" })), "");
  assert.equal(localLaunchRestriction(await read({ isServerHost: undefined })), "");
  assert.ok(localLaunchRestriction(await read({ isServerHost: null })));
  assert.ok(localLaunchRestriction(await read({ isServerHost: "false" })));
});

test("only Quick Start can link to the server monitor, independently of personal queue access", async () => {
  const station = { room: "A101", name: "PC01", lesson: "L01", context: "C".repeat(64) };
  const read = overrides => readServerCapabilities("lan", async () => Response.json({
    deployment: "lan", solverInstalled: true, isServerHost: true, accessMode: "workstation",
    registrationState: "server", authorized: true, station, adminPanelAvailable: true, ...overrides,
  }));
  const host = await read({});
  assert.equal(host.adminPanelAvailable, true);
  assert.equal(serverJobsTitle(host.station), "Расчёты рабочего места");
  assert.equal(workstationShortcut(host).href, "/api/monitor");
  assert.equal(workstationShortcut(host).label, "Монитор серверных расчётов");
  const noStation = await read({ authorized: false, station: null });
  assert.equal(workstationShortcut(noStation).href, "/api/monitor");
  assert.equal(canSubmitToServer(noStation), false);
  for (const change of [{ isServerHost: false }, { accessMode: "domain" }, { registrationState: null },
    { adminPanelAvailable: false }, { adminPanelAvailable: "true" }, { adminPanelAvailable: null }]) {
    const snapshot = await read(change);
    assert.ok(!snapshot.adminPanelAvailable);
    assert.equal(workstationShortcut(snapshot), null);
  }
  const client = await read({ isServerHost: false, registrationState: "registered" });
  assert.equal(client.adminPanelAvailable, false);
  assert.equal(workstationShortcut(client).href, "/api/registration");
  assert.equal(serverJobsTitle(client.station), serverJobsTitle(host.station));
});

test("an API outage retains the machine role but never grants queue access", async () => {
  for (const role of [true, false, null]) {
    const reply = await readServerCapabilities("lan", async () => { throw Error("offline"); }, role);
    assert.equal(reply.isServerHost, role);
    assert.equal(Boolean(localLaunchRestriction(reply)), role !== false);
    assert.equal(canSubmitToServer(reply), false);
    assert.equal(reply.authorized, false);
  }
});

test("registration is only offered by a compatible LAN server to a remote workstation profile", async () => {
  const remote = { deployment: "lan", accessMode: "workstation", isServerHost: false, authorized: false,
    solverInstalled: true, registrationState: "unregistered" };
  const read = overrides => readServerCapabilities("lan", async () => Response.json({ ...remote, ...overrides }));
  for (const registrationState of ["unregistered", "pending", "expired", "revoked"]) {
    const snapshot = await read({ registrationState });
    const prompt = registrationPrompt(snapshot);
    assert.equal(prompt.href, "/api/registration");
    assert.equal(prompt.label, registrationState === "pending" ? "Проверить заявку" : "Зарегистрировать рабочее место");
    const shortcut = workstationShortcut(snapshot);
    assert.equal(shortcut.href, prompt.href);
    assert.equal(shortcut.label, prompt.label);
    assert.equal(serverSubmissionBlock(snapshot), prompt.notice);
    assert.equal(canSubmitToServer(snapshot), false);
    assert.equal(localLaunchRestriction(snapshot), "");
  }
  for (const change of [{ isServerHost: true }, { isServerHost: null }, { isServerHost: undefined }, { accessMode: "domain" },
    { registrationState: undefined }, { registrationState: "unavailable" }, { registrationState: "other" }]) {
    assert.equal(registrationPrompt(await read(change)), null);
  }
  assert.equal(registrationPrompt(await readServerCapabilities("internet")), null);
  assert.equal(registrationPrompt(await readServerCapabilities("lan", async () => { throw Error("offline"); })), null);
});

test("Quick Start distinguishes station status from server administration and fails closed", async () => {
  const station = { room: "A101", name: "PC02", lesson: "L01", context: "B".repeat(64) };
  const read = overrides => readServerCapabilities("lan", async () => Response.json({
    deployment: "lan", accessMode: "workstation", solverInstalled: false, authorized: true,
    isServerHost: false, registrationState: "registered", station, ...overrides,
  }));
  const remote = await read({});
  assert.deepEqual(workstationShortcut(remote), {
    href: "/api/registration", label: "Проверить регистрацию", notice: stationLabel(station),
  });
  const host = await read({ isServerHost: true, registrationState: "server" });
  assert.equal(workstationShortcut(host).href, "/api/registration/admin");
  assert.equal(workstationShortcut(host).label, "Управление рабочими местами");
  for (const change of [{ isServerHost: null }, { isServerHost: true }, { registrationState: "server" },
    { registrationState: "unavailable" }, { registrationState: undefined }, { isServerHost: true, registrationState: undefined },
    { accessMode: "domain" }, { station: null }, { authorized: false }]) {
    assert.equal(workstationShortcut(await read(change)), null);
  }
  for (const server of [null, await readServerCapabilities("internet"), { ...host, deployment: "internet" },
    { ...host, apiAvailable: false }, { ...remote, apiAvailable: false }]) {
    assert.equal(workstationShortcut(server), null);
  }
});

test("only an active role and a valid workstation can grant access after registration", async () => {
  const station = { room: "A101", name: "PC02", lesson: "L01", context: "B".repeat(64) };
  const read = (registrationState, change) => readServerCapabilities("lan", async () => Response.json({
    deployment: "lan", accessMode: "workstation", isServerHost: false, authorized: true, station,
    solverInstalled: true, solverAvailable: true, serverCalculationEnabled: true, queueAvailable: true,
    canSubmit: true, readyCount: 2, registrationState, ...change,
  }));
  const profile = await read("registered");
  assert.equal(registrationPrompt(profile), null);
  assert.equal(canSubmitToServer(profile), true);
  assert.deepEqual(profile.station, station);
  const host = await read("server", { isServerHost: true });
  assert.equal(registrationPrompt(host), null);
  assert.equal(canSubmitToServer(host), true);
  assert.ok(localLaunchRestriction(host));
  for (const state of ["pending", "expired", "revoked", "unregistered", "unavailable", "unknown", "server"]) {
    const stale = await read(state);
    assert.equal(stale.authorized, false);
    assert.equal(stale.station, null);
    assert.equal(stale.readyCount, 0);
    assert.equal(canSubmitToServer(stale), false);
  }
  assert.equal((await read("registered", { authorized: false })).authorized, false);
  assert.equal((await read("registered", { station: null })).authorized, false);
});

test("OM requires an explicit capability and an authorized list of installed models", async () => {
  const read = overrides => readServerCapabilities("lan", async () => Response.json({
    deployment: "lan", authorized: true, solverInstalled: true, solverAvailable: true,
    canSubmit: true, serverCalculationEnabled: true, queueAvailable: true, ...overrides,
  }));
  for (const change of [{}, { omAvailable: true }, { omAvailable: "true", omModels: ["circuit"] },
    { omAvailable: true, omModels: [null, "../x", ""] }, { omAvailable: true, omModels: "circuit" }]) {
    const server = await read(change);
    assert.equal(server.omAvailable, false);
    assert.deepEqual(server.omModels, []);
    assert.equal(canSubmitToServer(server), true);
  }
  const full = { omAvailable: true, omModels: ["circuit", "dynamic"] };
  assert.deepEqual((await read(full)).omModels, full.omModels);
  assert.equal((await read(full)).omAvailable, true);
  assert.deepEqual((await read({ ...full, authorized: false })).omModels, []);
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
    assert.equal(response.accessMode, "domain");
    assert.equal(response.station, null);
    assert.equal(canSubmitToServer(response), key === null);
    assert.equal(response.readyCount, key === "authorized" ? 0 : 3);
  }
});

test("workstation access requires a confirmed seat and lesson, while local launch stays independent", async () => {
  const station = { room: "A101", name: "PC-01", lesson: "L_01", context: "AB".repeat(32) };
  const read = overrides => readServerCapabilities("lan", async () => Response.json({
    deployment: "lan", solverInstalled: true, solverAvailable: true, serverCalculationEnabled: true,
    queueAvailable: true, authorized: true, accessMode: "workstation", station, canSubmit: true, readyCount: 2,
    ...overrides,
  }));
  const confirmed = await read();
  assert.equal(confirmed.accessMode, "workstation");
  assert.deepEqual(confirmed.station, station);
  assert.equal(confirmed.readyCount, 2);
  assert.equal(canSubmitToServer(confirmed), true);
  assert.equal(stationLabel(confirmed.station), "A101 · PC-01 · Занятие L_01");
  assert.equal(serverJobsTitle(true), "Расчёты рабочего места");
  const domain = await read({ accessMode: "domain" });
  assert.equal(domain.station, null);
  assert.equal(canSubmitToServer(domain), true);
  assert.equal(serverJobsTitle(false), "Мои серверные расчёты");
  for (const overrides of [
    { authorized: false }, { accessMode: "unknown" }, { station: null }, { station: { ...station, context: "short" } },
    { station: { ...station, name: "PC/01" } }, { station: { ...station, lesson: "" } },
    { station: { ...station, room: "a".repeat(33) } },
  ]) {
    const denied = await read(overrides);
    assert.equal(denied.station, null);
    assert.equal(denied.authorized, false);
    assert.equal(denied.readyCount, 0);
    assert.equal(canSubmitToServer(denied), false);
    assert.equal(canOpenTaskList({ state: "ready" }, denied), true);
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
  assert.equal(canOpenTaskList({ state: "missing" }, result), true, "local list preparation needs no queue access");
});
