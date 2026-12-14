import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("LAN bundle matches the published build and refuses a LAN-only profile", async t => {
  const root = await mkdtemp(join(tmpdir(), "clark-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dist = join(root, "dist");
  await mkdir(join(root, "scripts"));
  await mkdir(dist);
  const script = join(root, "scripts/package-gui.py");
  await copyFile(new URL("../scripts/package-gui.py", import.meta.url), script);
  const run = () => spawnSync(process.platform === "win32" ? "python" : "python3", [script], { encoding: "utf8" });
  const put = (file, value) => writeFile(join(dist, file), JSON.stringify(value));
  const meta = { component: "editor", version: "5.0.0", base: "/clark-editor/" };
  await put("clark-gui.json", meta);
  await put("clark-deployment.json", { deployment: "lan" });
  await writeFile(join(dist, "index.html"), "CLARK");
  const refused = run();
  if (refused.error?.code === "ENOENT") return t.skip("Python 3 is available on Pages runners");
  assert.match(refused.stderr, /LAN profile cannot be published/);
  await put("clark-deployment.json", { deployment: "internet" });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const zip = await readFile(join(dist, "CLARK-Editor.zip"));
  const manifest = JSON.parse(await readFile(join(dist, "clark-release.json")));
  assert.deepEqual(manifest, { ...meta, file: "CLARK-Editor.zip", bytes: zip.length,
    sha256: createHash("sha256").update(zip).digest("hex") });
  assert.equal(run().status, 0);
  assert.deepEqual(await readFile(join(dist, manifest.file)), zip);
  await rm(join(dist, manifest.file));
  await put("clark-gui.json", { ...meta, component: "viewer", base: "/clark-viewer/" });
  assert.equal(run().status, 0);
  assert.equal(JSON.parse(await readFile(join(dist, "clark-release.json"))).file, "CLARK-Viewer.zip");
});
