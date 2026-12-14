import assert from "node:assert/strict";
import { test } from "node:test";
import { BroadcastChannel as NativeBroadcastChannel } from "node:worker_threads";
import { createTaskSelectionChannel as createChannel, pairedAppHref, readTaskSelection, TASK_SELECTION_CHANNEL } from "../src/services/taskSelectionChannel.js";

const createTaskSelectionChannel = options => createChannel({ discoveryMs: 0, ...options });

test("paired GUI links preserve the site and port on Pages and LAN, including a non-default port", () => {
  for (const [app, peer] of [["editor", "viewer"], ["viewer", "editor"]]) {
    const base = `/clark-${app}/`;
    for (const site of ["https://y26084670-blip.github.io", "https://classroom.test:8443"]) {
      const current = new URL(base + "?demo=true#tasks", site);
      assert.equal(new URL(pairedAppHref(app, base), current).href, `${site}/clark-${peer}/`);
    }
    assert.equal(pairedAppHref(app, "/"), `https://y26084670-blip.github.io/clark-${peer}/`);
  }
});

function directory(name, children = [], options = {}) {
  return { name, kind: "directory", identity: options.identity ?? {},
    async isSameEntry(other) { return this.identity === other.identity; },
    async queryPermission(descriptor) {
      assert.deepEqual(descriptor, { mode: "read" });
      return options.permission ?? "granted";
    },
    async *entries() {
      await options.beforeRead?.();
      if (options.error) throw options.error;
      for (const child of children) yield [child.name, child];
    },
  };
}
const selection = baseHandle => ({ baseHandle, projectName: "Проект 10", taskName: "Задание 2" });
function fixture() {
  const task = directory("Задание 2"), project = directory("Проект 10", [directory("Задание 10"), task]);
  const root = directory("clark.projects", [project, { name: "ignore.txt", kind: "file" }, directory("Проект 2")]);
  return { root, project, task };
}
function bus() {
  const channels = new Set(), messages = [];
  class Channel {
    constructor(name) { assert.equal(name, TASK_SELECTION_CHANNEL); channels.add(this); }
    postMessage(message) {
      messages.push(message);
      for (const other of channels) if (other !== this) queueMicrotask(() => other.onmessage?.({ data: message }));
    }
    close() { channels.delete(this); }
  }
  return { Channel, channels, messages };
}

test("fresh directories select names in natural order using receiver handles", async () => {
  const { root, project, task } = fixture();
  const remoteHandle = { identity: root.identity };
  const result = await readTaskSelection(root, selection(remoteHandle));
  assert.deepEqual(result.projects.map(item => item.name), ["Проект 2", "Проект 10"]);
  assert.deepEqual(result.tasks.map(item => item.name), ["Задание 2", "Задание 10"]);
  assert.equal(result.project.handle, project); assert.equal(result.task.handle, task);
});

test("different roots with identical names fail before directory enumeration", async () => {
  let reads = 0;
  const root = directory("clark.projects", [], { beforeRead: () => reads++ });
  await assert.rejects(readTaskSelection(root, selection(directory(root.name))), /разные базовые/u);
  assert.equal(reads, 0);
});

test("full selection switches to another accessible catalog using receiver handles", async () => {
  const { root, project, task } = fixture();
  const previous = directory("clark.other", []);
  const result = await readTaskSelection(previous, selection({ identity: root.identity }), {
    catalogs: [{ name: previous.name, handle: previous }, { name: root.name, handle: root }],
  });
  assert.equal(result.root, root); assert.equal(result.project.handle, project); assert.equal(result.task.handle, task);
});

test("catalog lookup works without a current catalog but cannot use sender-only access", async () => {
  const { root } = fixture();
  const result = await readTaskSelection(null, selection(root), { catalogs: [{ name: root.name, handle: root }] });
  assert.equal(result.root, root);
  await assert.rejects(readTaskSelection(directory("clark.other"), selection(root)), /недоступен/);
});

test("catalog identity lookup rejects stale requests and lost permission on the destination", async () => {
  const old = directory("clark.old"), { root } = fixture();
  let current = true;
  old.isSameEntry = async () => { current = false; return false; };
  await assert.rejects(readTaskSelection(old, selection(root), {
    catalogs: [{ handle: root }], isCurrent: () => current,
  }), /отменён/);
  const denied = directory("clark.denied", [], { permission: "denied" });
  await assert.rejects(readTaskSelection(null, selection(denied), { catalogs: [{ handle: denied }] }), /утрачен/);
});

test("missing root and lost permissions require explicit directory selection", async () => {
  const { root } = fixture();
  await assert.rejects(readTaskSelection(null, selection(root)), /не выбран/u);
  for (const permission of ["prompt", "denied"]) {
    const handle = directory("clark.projects", [], { permission });
    await assert.rejects(readTaskSelection(handle, selection(handle)), /Доступ.*утрачен/u);
  }
});

test("missing projects and tasks give distinct errors", async () => {
  const { root } = fixture();
  await assert.rejects(readTaskSelection(root, { ...selection(root), projectName: "Нет проекта" }), /Проект.*отсутствует/u);
  await assert.rejects(readTaskSelection(root, { ...selection(root), taskName: "Нет задания" }), /Задание.*отсутствует/u);
});

test("access errors and stale directory reads cannot apply a selection", async () => {
  const denied = directory("base", [], { error: new DOMException("Denied", "NotAllowedError") });
  await assert.rejects(readTaskSelection(denied, selection(denied)), /Нет доступа/u);
  let current = true;
  const stale = directory("base", [], { beforeRead: () => { current = false; } });
  await assert.rejects(readTaskSelection(stale, selection(stale), { isCurrent: () => current }), /отменён/u);
});

test("invalid names never traverse outside the expected project/task levels", async () => {
  const { root } = fixture();
  for (const taskName of ["", ".", "..", "x/y", "x\\y", "\0", null]) {
    await assert.rejects(readTaskSelection(root, { ...selection(root), taskName }), /некорректная/u);
  }
});

test("both directions receive and acknowledge exactly once without echo requests", async () => {
  const transport = bus(), received = [], focused = [], { root } = fixture();
  const editor = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel,
    onSelection: async request => { received.push("editor"); await readTaskSelection(root, request); },
    focusWindow() { assert.equal(received.at(-1), "editor"); focused.push("editor"); } });
  const viewer = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    onSelection: async request => { received.push("viewer"); await readTaskSelection(root, request); },
    focusWindow() { assert.equal(received.at(-1), "viewer"); focused.push("viewer"); } });
  try {
    await editor.select(selection(root)); await viewer.select(selection(root));
    assert.deepEqual(received, ["viewer", "editor"]);
    assert.deepEqual(focused, ["viewer", "editor"]);
    assert.deepEqual(transport.messages.map(item => item.type), [
      "find-receiver", "receiver-offer", "select-task", "selection-result",
      "find-receiver", "receiver-offer", "select-task", "selection-result",
    ]);
    assert.notEqual(transport.messages[0].requestId, transport.messages[4].requestId);
  } finally { editor.dispose(); viewer.dispose(); }
});

test("receiver failures reach the sender", async () => {
  const transport = bus(), { root } = fixture();
  let focused = false;
  const editor = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel });
  const viewer = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    onSelection() { throw new Error("Viewer занят"); }, focusWindow() { focused = true; } });
  try { await assert.rejects(editor.select(selection(root)), /Viewer занят/u); assert.equal(focused, false); }
  finally { editor.dispose(); viewer.dispose(); }
});

test("concurrent incoming requests cannot overtake an active selection", async () => {
  const transport = bus(), { root } = fixture();
  let release, started;
  const begun = new Promise(resolve => { started = resolve; });
  const pause = new Promise(resolve => { release = resolve; });
  const editor = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel });
  const viewer = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    async onSelection() { started(); await pause; } });
  try {
    const first = editor.select(selection(root)); await begun;
    await assert.rejects(editor.select(selection(root)), /предыдущего перехода/u);
    release(); await first;
  } finally { release(); editor.dispose(); viewer.dispose(); }
});

test("wrong targets, unknown versions and unrelated responses are ignored", async () => {
  const transport = bus(); let called = 0;
  const editor = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel,
    onSelection() { called++; } });
  const remote = new transport.Channel(TASK_SELECTION_CHANNEL);
  try {
    const message = { version: 2, type: "select-task", source: "viewer", target: "editor", requestId: "test", sourceInstanceId: "remote" };
    remote.postMessage({ ...message, target: "viewer" });
    remote.postMessage({ ...message, source: "editor" });
    remote.postMessage({ ...message, version: 1 });
    remote.postMessage({ ...message, type: "selection-result", ok: true });
    await new Promise(resolve => queueMicrotask(resolve)); assert.equal(called, 0);
  } finally { remote.close(); editor.dispose(); }
});

test("closed peer times out and disposal rejects pending requests and closes the channel", async () => {
  const transport = bus(), { root } = fixture();
  const editor = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel, timeoutMs: 5 });
  await assert.rejects(editor.select(selection(root)), /Viewer не ответил/u);
  const pending = editor.select(selection(root)); editor.dispose();
  await assert.rejects(pending, /Страница закрыта/u); assert.equal(transport.channels.size, 0);
});

test("unsupported channels and cloning failures report errors without leaving timers", async () => {
  const { root } = fixture();
  const unsupported = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: null });
  assert.equal(unsupported.supported, false);
  await assert.rejects(unsupported.select(selection(root)), /недоступен/u); unsupported.dispose();
  class BrokenChannel { postMessage() { throw new DOMException("Cannot clone", "DataCloneError"); } close() {} }
  const broken = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: BrokenChannel });
  await assert.rejects(broken.select(selection(root)), /передать команду.*Cannot clone/u); broken.dispose();
});


test("blocked window focus does not fail or repeat a successful selection", async () => {
  const transport = bus(), { root } = fixture(); let selected = 0, focused = 0;
  const editor = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel });
  const viewer = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    async onSelection(request) { await readTaskSelection(root, request); selected++; },
    focusWindow() { focused++; throw new DOMException("Blocked", "NotAllowedError"); } });
  try {
    await editor.select(selection(root));
    assert.equal(selected, 1); assert.equal(focused, 1);
    assert.equal(transport.messages.at(-1).ok, true);
  } finally { editor.dispose(); viewer.dispose(); }
});

test("a receiver disposed during selection cannot raise a stale tab", async () => {
  const transport = bus(), { root } = fixture(); let focused = 0;
  const editor = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel, timeoutMs: 5 });
  const viewer = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    onSelection() { viewer.dispose(); }, focusWindow() { focused++; } });
  try { await assert.rejects(editor.select(selection(root)), /Viewer не ответил/u); assert.equal(focused, 0); }
  finally { editor.dispose(); viewer.dispose(); }
});


test("refresh a stale receiving disk catalog list by exact handle identity", async () => {
  const { root, task } = fixture(), old = directory("clark.old");
  const disk = directory("Disk", [old, root]);
  const selected = await readTaskSelection(old, selection(root), { diskHandle: disk, catalogs: [{ name: old.name, handle: old }] });
  assert.equal(selected.diskHandle, disk); assert.equal(selected.root, root); assert.equal(selected.task.handle, task);
  assert.deepEqual(selected.catalogs.map(item => item.name), ["clark.old", "clark.projects"]);
});

test("explicit selection adopts the sender disk even when receiver has a different disk or none", async () => {
  const { root } = fixture(), sameName = directory(root.name), oldDisk = directory("Other disk", [sameName]);
  const disk = directory("Sender disk", [root, directory("clark.app"), directory("System")]);
  for (const old of [null, sameName]) {
    const selected = await readTaskSelection(old, { ...selection(root), diskHandle: disk }, { diskHandle: old ? oldDisk : null });
    assert.equal(selected.diskHandle, disk); assert.equal(selected.root, root);
    assert.deepEqual(selected.catalogs.map(item => item.name), [root.name]);
  }
});

test("sender handle must belong to the supplied project disk; names and nested directories cannot substitute", async () => {
  const { root } = fixture();
  for (const disk of [directory("Disk", [directory(root.name)]), directory("Disk", [directory("nested", [root])])]) {
    await assert.rejects(readTaskSelection(directory("clark.old"), { ...selection(root), diskHandle: disk }), /недоступен/);
  }
});

test("transferred disks never prompt for permission, enumerate denied content, or accept a stale request", async () => {
  const { root } = fixture();
  for (const permission of ["prompt", "denied"]) {
    const disk = directory("Disk", [root], { permission, beforeRead() { assert.fail("denied disk was enumerated"); } });
    disk.requestPermission = () => assert.fail("background prompt");
    await assert.rejects(readTaskSelection(directory("clark.old"), { ...selection(root), diskHandle: disk }), /недоступен/);
  }
  let current = true;
  const disk = directory("Disk", [root], { beforeRead() { current = false; } });
  await assert.rejects(readTaskSelection(null, { ...selection(root), diskHandle: disk }, { isCurrent: () => current }), /отменён/);
});

test("selection transport includes the granted disk for both directions", async () => {
  for (const app of ["editor", "viewer"]) {
    const { Channel } = bus(), { root } = fixture(), disk = directory("Disk", [root]);
    let received;
    const receiver = createTaskSelectionChannel({ app: app === "editor" ? "viewer" : "editor", BroadcastChannelClass: Channel,
      onSelection: message => { received = message; } });
    const sender = createTaskSelectionChannel({ app, BroadcastChannelClass: Channel });
    try { await sender.select({ ...selection(root), diskHandle: disk }); assert.equal(received.diskHandle, disk); }
    finally { sender.dispose(); receiver.dispose(); }
  }
});

test("several ready tabs execute in the most recently active receiver only, in both directions", async () => {
  for (const app of ["editor", "viewer"]) {
    const transport = bus(), { root } = fixture(), selected = [], focused = [];
    const target = app === "editor" ? "viewer" : "editor";
    const peers = [10, 20].map(lastActiveAt => createTaskSelectionChannel({
      app: target, BroadcastChannelClass: transport.Channel,
      getActivity: () => ({ focused: false, lastActiveAt }),
      onSelection: () => selected.push(lastActiveAt), focusWindow: () => focused.push(lastActiveAt),
    }));
    const sender = createTaskSelectionChannel({ app, BroadcastChannelClass: transport.Channel });
    try {
      await sender.select(selection(root));
      assert.deepEqual(selected, [20]); assert.deepEqual(focused, [20]);
      assert.equal(transport.messages.filter(message => message.type === "select-task").length, 1);
    } finally { sender.dispose(); peers.forEach(peer => peer.dispose()); }
  }
});

test("a busy recent tab cannot overrule a successful fallback tab, in both directions", async () => {
  for (const app of ["editor", "viewer"]) {
    const transport = bus(), { root } = fixture(), calls = [], focused = [];
    const target = app === "editor" ? "viewer" : "editor";
    const busy = createTaskSelectionChannel({ app: target, BroadcastChannelClass: transport.Channel,
      getActivity: () => ({ lastActiveAt: 20 }),
      onSelection() { calls.push("busy"); throw new Error("Занятое окно"); },
      focusWindow() { assert.fail("busy receiver requested focus"); } });
    const ready = createTaskSelectionChannel({ app: target, BroadcastChannelClass: transport.Channel,
      getActivity: () => ({ lastActiveAt: 10 }),
      async onSelection(request) { await readTaskSelection(root, request); calls.push("ready"); },
      focusWindow() { focused.push("ready"); } });
    const sender = createTaskSelectionChannel({ app, BroadcastChannelClass: transport.Channel });
    try {
      await sender.select(selection(root));
      assert.deepEqual(calls, ["busy", "ready"]); assert.deepEqual(focused, ["ready"]);
      const commands = transport.messages.filter(message => message.type === "select-task");
      assert.equal(commands.length, 2); assert.notEqual(commands[0].targetInstanceId, commands[1].targetInstanceId);
    } finally { sender.dispose(); busy.dispose(); ready.dispose(); }
  }
});

test("all busy tabs return a failure after each addressed receiver has refused", async () => {
  const transport = bus(), { root } = fixture(), calls = [];
  const peers = [10, 20].map(lastActiveAt => createTaskSelectionChannel({
    app: "viewer", BroadcastChannelClass: transport.Channel, getActivity: () => ({ lastActiveAt }),
    onSelection() { calls.push(lastActiveAt); throw new Error(`Занято ${lastActiveAt}`); },
  }));
  const sender = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel });
  try {
    await assert.rejects(sender.select(selection(root)), /Занято 20/);
    assert.deepEqual(calls, [20, 10]);
  } finally { sender.dispose(); peers.forEach(peer => peer.dispose()); }
});

test("unaddressed, stale and legacy replies cannot finish an active request", async () => {
  const transport = bus(), { root } = fixture();
  let release, started, settled = false;
  const begun = new Promise(resolve => { started = resolve; });
  const pause = new Promise(resolve => { release = resolve; });
  const sender = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel });
  const busy = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    getActivity: () => ({ lastActiveAt: 20 }), onSelection() { throw new Error("занят"); } });
  const receiver = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    getActivity: () => ({ lastActiveAt: 10 }), async onSelection() { started(); await pause; } });
  const remote = new transport.Channel(TASK_SELECTION_CHANNEL);
  try {
    const result = sender.select(selection(root)).finally(() => { settled = true; });
    await begun;
    const replies = transport.messages.filter(message => message.type === "selection-result");
    const stale = replies[0];
    const command = transport.messages.filter(message => message.type === "select-task").at(-1);
    remote.postMessage({ ...stale, ok: true });
    remote.postMessage({ ...stale, sourceInstanceId: command.targetInstanceId, targetInstanceId: "other-tab", ok: true });
    remote.postMessage({ ...stale, sourceInstanceId: command.targetInstanceId, version: 1, ok: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    release(); await result; assert.equal(settled, true);
  } finally { release(); sender.dispose(); busy.dispose(); receiver.dispose(); remote.close(); }
});

test("disposal during discovery never executes a command later", async () => {
  const transport = bus(), { root } = fixture(); let calls = 0;
  const sender = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: transport.Channel, discoveryMs: 10 });
  const receiver = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    onSelection() { calls++; } });
  try {
    const result = sender.select(selection(root));
    sender.dispose(); await assert.rejects(result, /Страница закрыта/);
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(calls, 0);
    assert.equal(transport.messages.filter(message => message.type === "select-task").length, 0);
  } finally { sender.dispose(); receiver.dispose(); }
});

test("a peer discovered after the initial collection window can still receive the command", async () => {
  const transport = bus(), { root } = fixture(); let calls = 0, receiver;
  class DelayedChannel extends transport.Channel {
    postMessage(message) {
      if (message.type === "receiver-offer") setTimeout(() => super.postMessage(message), 10);
      else super.postMessage(message);
    }
  }
  const sender = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: DelayedChannel });
  receiver = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: DelayedChannel,
    onSelection() { calls++; } });
  try { await sender.select(selection(root)); assert.equal(calls, 1); }
  finally { sender.dispose(); receiver.dispose(); }
});

test("a structured-clone failure after discovery does not execute any receiver", async () => {
  const transport = bus(), { root } = fixture(); let calls = 0;
  class BrokenCommandChannel extends transport.Channel {
    postMessage(message) {
      if (message.type === "select-task") throw new DOMException("Cannot clone handle", "DataCloneError");
      super.postMessage(message);
    }
  }
  const sender = createTaskSelectionChannel({ app: "editor", BroadcastChannelClass: BrokenCommandChannel });
  const receiver = createTaskSelectionChannel({ app: "viewer", BroadcastChannelClass: transport.Channel,
    onSelection() { calls++; } });
  try { await assert.rejects(sender.select(selection(root)), /Cannot clone handle/); assert.equal(calls, 0); }
  finally { sender.dispose(); receiver.dispose(); }
});

test("native BroadcastChannel selects one receiver despite a busy duplicate in both directions", async () => {
  for (const app of ["editor", "viewer"]) {
    const suffix = globalThis.crypto.randomUUID(), calls = [];
    class Channel extends NativeBroadcastChannel {
      constructor(name) { super(`${name}.${suffix}`); }
    }
    const target = app === "editor" ? "viewer" : "editor";
    const options = { BroadcastChannelClass: Channel, discoveryMs: 25, timeoutMs: 2000 };
    const sender = createTaskSelectionChannel({ app, ...options });
    const busy = createTaskSelectionChannel({ app: target, ...options,
      getActivity: () => ({ lastActiveAt: 20 }),
      onSelection() { calls.push("busy"); throw new Error("занят"); } });
    const ready = createTaskSelectionChannel({ app: target, ...options,
      getActivity: () => ({ lastActiveAt: 10 }),
      onSelection(request) { calls.push("ready"); assert.equal(request.baseHandle.name, "disk"); } });
    try {
      await sender.select(selection({ name: "disk" }));
      assert.deepEqual(calls, ["busy", "ready"]);
    } finally { sender.dispose(); busy.dispose(); ready.dispose(); }
  }
});
