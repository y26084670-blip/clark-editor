import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createTaskPackage, validateRelativePath } from "../src/services/taskPackageService.js";

function directory(tree) {
  return {
    kind: "directory",
    async getDirectoryHandle(name, options) {
      assert.equal(options.create, false);
      if (!tree[name]) throw new DOMException(name, "NotFoundError");
      return directory(tree[name]);
    },
    async *entries() {
      for (const [name, value] of Object.entries(tree)) {
        if (typeof value === "function") yield [name, { kind: "file", getFile: value }];
        else if (typeof value === "string") yield [name, { kind: "file", getFile: () => new Blob([value]) }];
        else yield [name, directory(value)];
      }
    },
  };
}

function task(extra) {
  return {
    taskPath: "Проект/Магнит",
    rootHandle: directory({ Проект: { Магнит: {
      input3XX: { "general.txt": "abc", "conrab.txt": "1", ...extra },
      output3XX: { "_summary_out.txt": "старые данные" },
      "secret.txt": "вне задания",
    } } }),
  };
}

test("snapshot includes local libraries, optional markers and UTF-8 data, without old results or executables", async () => {
  const { name, files, blobs } = await createTaskPackage(task({
    "_nogo.e3d": "", "_2d.e3d": "", xapLibFMM: { "сталь.txt": "µ=10" },
    xapLibHTS: { "data.txt": "α" }, "run.PS1": "forbidden", "data.exe": "forbidden",
  }));
  assert.equal(name, "Магнит");
  const expected = ["_2d.e3d", "_nogo.e3d", "conrab.txt", "general.txt", "xapLibFMM/сталь.txt", "xapLibHTS/data.txt"];
  assert.deepEqual(files.map(item => item.path), expected.map(path => "input3XX/" + path));
  for (const [index, text] of ["", "", "1", "abc", "µ=10", "α"].entries()) {
    assert.equal(await blobs[index].text(), text);
    assert.equal(files[index].size, Buffer.byteLength(text));
    assert.equal(files[index].sha256, createHash("sha256").update(text).digest("hex"));
  }
});

test("Windows paths cannot leave their root, collide or use reserved device names", async () => {
  assert.deepEqual(validateRelativePath("input3XX/А 1.txt"), ["input3XX", "А 1.txt"]);
  for (const name of ["", "../u", "/tmp/z", "C:/file", "dir//name", "./data", "x\\y", "name. ", "name.", "file:stream",
    "con.dat", "Aux", "lpt9", "COM¹.txt", "CONOUT$", "x".repeat(241), Array(13).fill("a").join("/")]) {
    assert.throws(() => validateRelativePath(name), /путь/);
  }
  await assert.rejects(createTaskPackage(task({ "GENERAL.txt": "2" })), /Повторяющееся/);
  await assert.rejects(createTaskPackage(task({ "file/sub": "3" })), /имя/);
  await assert.rejects(createTaskPackage({ ...task(), taskPath: "../clark.other/P/T" }), /путь/);
  await assert.rejects(createTaskPackage({ ...task(), rootHandle: null }), /Недоступен/);
});

test("required files, entry count and byte limit are checked before reading file contents", async () => {
  const missing = task();
  missing.rootHandle = directory({ Проект: { Магнит: { input3XX: { "general.txt": "{}" } } } });
  await assert.rejects(createTaskPackage(missing), /conrab.txt/);
  await assert.rejects(createTaskPackage(task({ huge: () => ({ size: 128 * 1024 * 1024 }) })), /128 МиБ/);
  const many = Object.fromEntries(Array.from({ length: 4095 }, (_, i) => ["f" + i, ""]));
  await assert.rejects(createTaskPackage(task(many)), /4096/);
});

test("snapshot fails if inputs change before upload", async () => {
  let version = 0;
  await assert.rejects(createTaskPackage(task({ dynamic: () => new Blob(["a".repeat(++version)]) })), /изменились/);
});

test("active OM selector, user-specified configuration files and REAL64 are checked in the uploaded bytes", async () => {
  const options = { calculationType: "modelica", omModels: ["circuit"] };
  const selector = JSON.stringify({ schema: "clark-om-client/1", model: "circuit",
    dataFile: "task.json", couplingFile: "exchange.json" });
  const om = { "om-client.json": selector, "general.txt": '\ufeff{"doubleFloat":true}\r\nextra',
    "task.json": "{}", "exchange.json": "{}" };
  const pkg = await createTaskPackage(task(om), options);
  assert.equal(pkg.files.length, 5);
  assert.equal(await pkg.blobs[pkg.files.findIndex(item => item.path.endsWith("om-client.json"))].text(), selector);
  await assert.rejects(createTaskPackage(task(om)), /ОМ-модель/);
  await assert.rejects(createTaskPackage(task(om), { ...options, omModels: ["dynamic"] }), /недоступна.*circuit/);
  const disabled = task({ "_om-client.json": selector });
  await createTaskPackage(disabled);
  await assert.rejects(createTaskPackage(disabled, options), /om-client\.json/);
  for (const [extra, expected] of [
    [{ "_om-client.json": selector }, /одновременно/],
    [{ "general.txt": '{"doubleFloat":"true"}' }, /REAL64/],
    [{ "general.txt": '{"doubleFloat":false}\n{"doubleFloat":true}' }, /REAL64/],
    [{ "om-client.json": selector.replace("task.json", "../bad.json") }, /dataFile/],
    [{ "om-client.json": selector.replace("task.json", "other.json") }, /other\.json/],
    [{ "exchange.json": "invalid" }, /exchange\.json/],
    [{ "task.json": '{"a":1,"a":2}' }, /повторное/],
  ]) await assert.rejects(createTaskPackage(task({ ...om, ...extra }), options), expected);
});
