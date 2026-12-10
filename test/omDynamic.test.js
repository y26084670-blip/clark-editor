import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateOMInputs, validateOMPreset, usesTaskPulses } from "../src/services/omClientService.js";
const preset = JSON.parse(await readFile(new URL("../src/data/om-presets/dynamic.json", import.meta.url)));
test("dynamic preset derives both body ports from IDs and contact groups", () => {
  validateOMPreset(preset);
  const data = structuredClone(preset.data);
  data.bodies[0].id = 42; data.bodies[0].groups = [4,81];
  const check = () => validateOMInputs(preset.selection,data,preset.coupling,preset,[],{elements:[{take:4},{take:81}]});
  assert.doesNotThrow(check);
  data.bodies.push({id:9,groups:[4],density:1000});
  assert.throws(check,/группа 4/);
  data.bodies[1].groups = [99]; assert.throws(check,/отсутствует/);
});
test("optional simultaneous electrical branches reference the circuit ports only", () => {
  const data=structuredClone(preset.data), coupling=structuredClone(preset.coupling);
  data.circuit={phases:1,parallel:1,floatingNeutral:false,branches:[{L_H:1,R_Ohm:2}],emf:[{pulse:1,amplitude:2}]};
  coupling.inputs=[{kind:"AMP",indices:[2]}];
  coupling.outputs=[{kind:"PSI",indices:[3]},{kind:"RSP",indices:[2]}];
  assert.ok(usesTaskPulses(preset,data));
  assert.doesNotThrow(()=>validateOMInputs(preset.selection,data,coupling,preset));
  data.circuit.floatingNeutral=true;
  assert.throws(()=>validateOMInputs(preset.selection,data,coupling,preset),/нейтрали/);
});
