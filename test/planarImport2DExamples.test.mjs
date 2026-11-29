import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { examples } from "../src/services/geometryPreparation.js";
import { readPlanarSource, preparePlanarGeometry, buildPlanarTask } from "../src/services/planarImport2D/task.js";
import { unpackKvVertices } from "../src/services/solver/geometryKv.js";
import { createElementPointMapper } from "../src/services/visualization/geometryDiscretization.js";
import { rotateSection } from "../src/services/planarImport2D/symmetry.js";

// Signatures of the two independently solved tasks. Quantize coordinates
// to 10^-5 mm and density to 10^-8 before comparing material and source per EO.
const controls = {
  structured: { kv: 129, M: 7568, J: 378, tau64: 0.1, digest: "1c38e0767abb946fb9b05b3cde83d7bbc97fef2234867d07b974fe26bfd98a46" },
  compact: { kv: 69, M: 7582, J: 324, tau64: 0.3, digest: "58cd4236ca54acb01141d92103a50c9689f8d5f36ffe12d7cade11742f7a22d4" },
};
// Compare the native solver geometry after expanding all rotational images.
function physicalDigest(records, currents) {
  const cells = [];
  let source = 0;
  for (const kv of records) {
    const { vertices, err } = unpackKvVertices(kv.geo, kv.geoType);
    assert.equal(err, 0);
    const point = createElementPointMapper(vertices);
    const [nx, ny, nz] = kv.dp;
    assert.equal(nx, 1);
    const s = kv.sym;
    assert.deepEqual([kv.dr, s.vi, s.r0], [[0,0,0], [0,0,0], [0,0,0]]);
    assert.deepEqual([s.ps, s.kya, s.kyp], [1,0,0]);
    for (let iy = 0; iy < ny; iy++) for (let iz = 0; iz < nz; iz++) {
      const corners = [[iy,iz], [iy+1,iz], [iy+1,iz+1], [iy,iz+1]]
        .map(([y,z]) => point(0.5, y / ny, z / nz).slice(1));
      for (let local = 0; local < s.ls; local++) for (let azimuth = 0; azimuth < s.as; azimuth++) {
        const angle = (local * s.yl + azimuth * s.ya) * Math.PI / 180;
        const polygon = corners.map(p => rotateSection(p, angle).map(x => Math.round(x * 1e5 + 0.31)).join(",")).sort();
        const density = kv.targ === 2 ? Math.round(currents[source++] * 1e8) : 0;
        cells.push(JSON.stringify([polygon, kv.targ, kv.xapName, kv.take, density]));
      }
    }
  }
  assert.equal(currents.length, 3 * source);
  return createHash("sha256").update(cells.sort().join("\n")).digest("hex");
}

for (const example of examples.planar2da) {
  test(`bundled FEMM example reproduces solved ${example.layout} task`, async () => {
    const source = await readFile(new URL(`../public/geometry/${example.file}`, import.meta.url), "utf8");
    const input = readPlanarSource(source, example.file);
    const pair = input.faces.filter(f => f.kind === "magnetic").map(f => f.id);
    assert.equal(pair.length, 2);
    const geometry = preparePlanarGeometry(input, {
      ...example, controls: { ...example.controls, pairs: [pair] },
    });
    const options = { ...example.grid, lengthX: input.model.depth, allowOpenBoundary: true, tau64: example.tau64 };
    const result = await buildPlanarTask(geometry, options);
    const files = new Map(result.entries.map(entry => [entry.name, entry.data]));
    const records = name => files.get(`input3XX/${name}.txt`).trim().split(/\r?\n/).map(line => JSON.parse(line));
    const ref = controls[example.layout];
    const kvs = records("kvs");
    assert.equal(kvs.length, ref.kv);
    assert.equal(physicalDigest(kvs, records("mhj")[0].v), ref.digest);
    assert.deepEqual([result.audit.ram.NM, result.audit.ram.NJ], [ref.M, ref.J]);
    assert.ok(files.has("input3XX/_2d.e3d") && files.has("input3XX/_nogo.e3d"));
    assert.ok(![...files.keys()].some(key => key.startsWith("output3XX/")));
    assert.deepEqual(records("conrab").map(r => [r.EPS, r.TAU]), [[0.005, 0.3], [0.005, ref.tau64]]);
    assert.equal(records("general")[0].doubleFloat, true);
    assert.equal(result.audit.lengthX, 6000);
    assert.equal(records("mhj")[0].v.length, 3 * ref.J);
    const [gap] = records("tks");
    assert.ok(Math.abs(Math.hypot(gap.geo[1], gap.geo[2]) - 585) < 1e-8);
    assert.equal(gap.sym.ls * gap.dp[1], 720);
    if (example.layout === "structured") {
      for (const index of [106, 117]) assert.deepEqual(kvs[index].dp, [1, 2, 4]);
      assert.equal(result.audit.ram.grid.contactMismatches, 0);
      assert.equal(result.audit.ram.grid.all.triangles, 0);
    }
    await assert.rejects(buildPlanarTask(geometry, { ...options, tau64: NaN }), /TAU/);
  });
}
