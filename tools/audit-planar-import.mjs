// Run on a directory holding the four supplied FEM/ANS pairs; no data are written there.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseFemm} from '../src/services/planarImport2D/femm.js';
import {reconstructFaces} from '../src/services/planarImport2D/geometry.js';
const dir=process.argv[2];if(!dir)throw Error('Usage: node tools/audit-planar-import.mjs DIRECTORY_WITH_PAIRS');
const norm=s=>s.replace(/^\uFEFF/,'').replace(/\r\n|\r/g,'\n').trimEnd();
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
let reference;const results=[];
for(let mode=1;mode<=4;mode++){
  const base=path.join(dir,`TVV320_control_point${mode}`),fsrc=fs.readFileSync(base+'.fem','utf8'),asrc=fs.readFileSync(base+'.ans','utf8');
  const pos=asrc.indexOf('[Solution]');assert.ok(pos>=0);assert.equal(norm(fsrc),norm(asrc.slice(0,pos)));
  const fm=parseFemm(fsrc),m=parseFemm(asrc),g=reconstructFaces(m),seen=new Set(),areas={},map=[];
  const {solution,...ansModel}=m;assert.deepEqual(fm,ansModel);
  assert.equal(g.faces.length,151);assert.equal(m.labels.length,151);assert.equal(m.solution.nodes.length,77642);assert.equal(m.solution.elements.length,155162);
  for(const label of m.labels){
    const face=g.faceAt(label.point);assert.ok(!seen.has(face.id),'Duplicate region assignment');seen.add(face.id);map.push(face.id);
    const k=m.materials[label.material-1].name,a=areas[k]??={regions:0,analytic:0,femMesh:0,maxRegionError:0};
    const mesh=m.solution.labelAreas[label.id];a.regions++;a.analytic+=face.area;a.femMesh+=mesh;a.maxRegionError=Math.max(a.maxRegionError,Math.abs(face.area-mesh));
  }
  assert.equal(seen.size,g.faces.length);let maxB=0;
  const ampTurns=new Float64Array(m.labels.length);
  for(let i=0;i<m.solution.elements.length;i++){const e=m.solution.elements[i];assert.equal(e.length,8);ampTurns[e[3]]+=m.solution.area[i]*e[7];}
  let maxCurrentError=0,netCurrent=0;
  for(const l of m.labels){const target=l.circuit?l.turns*m.circuits[l.circuit-1].current:0;maxCurrentError=Math.max(maxCurrentError,Math.abs(ampTurns[l.id]-target));netCurrent+=ampTurns[l.id];}
  assert.ok(maxCurrentError<1e-6);assert.ok(Math.abs(netCurrent)<1e-6);
  for(let e=0;e<m.solution.B.length;e+=2)maxB=Math.max(maxB,Math.hypot(m.solution.B[e],m.solution.B[e+1]));
  const geometryHash=hash([m.points,m.edges,m.labels,m.materials,m.boundaries,m.circuits.map(({id,name,type})=>({id,name,type})),map]);
  const meshHash=hash([m.solution.nodes.map(n=>n.slice(0,2)),m.solution.elements.map(e=>e.slice(0,4))]);
  if(reference){assert.equal(geometryHash,reference.geometryHash);assert.equal(meshHash,reference.meshHash);}
  else reference={geometryHash,meshHash};
  results.push({mode,geometryHash,meshHash,faces:g.faces.length,matchedLabels:seen.size,areas,maxB,maxCurrentError,netCurrent,diagnostics:m.diagnostics});
}
console.log(JSON.stringify(results,null,2));
