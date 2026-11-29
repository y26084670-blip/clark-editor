// Full export regression on the four supplied FEMM regimes. This checks
// procedural geometry + native input generation, not a CLARK field solve.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readPlanarSource,preparePlanarGeometry,buildPlanarTask} from '../src/services/planarImport2D/task.js';
import {polygonArea,subdivideSection} from '../src/services/planarImport2D/geometry.js';
import {rotateSection} from '../src/services/planarImport2D/symmetry.js';
const repoFem=process.argv[2]==='--repository-fem';
const dir=repoFem?'public/geometry':process.argv[2],out=process.argv[3];
if(!dir)throw Error('Usage: node tools/audit-planar-task.mjs DIRECTORY_WITH_PAIRS|--repository-fem [OUTPUT_DIRECTORY]');
const opts={tolerance:1,minEdge:1,lengthX:6000,targetEdge:25,ramGiB:1,reserveGiB:.125,allowOpenBoundary:true};
const hash=x=>createHash('sha256').update(x).digest('hex');
const results=[];let reference;
for(let mode=1;mode<=(repoFem?2:4);mode++){
  const file=repoFem?`TVV320_${mode}.fem`:`TVV320_control_point${mode}.ans`,src=fs.readFileSync(path.join(dir,file),'utf8');
  const t=performance.now(),input=readPlanarSource(src,file),geom=preparePlanarGeometry(input,opts);
  assert.equal(input.faces.length,151);assert.deepEqual(geom.issues,[]);const t1=performance.now();
  const r=await buildPlanarTask(geom,opts),t2=performance.now();
  const kv=r.entries.find(e=>e.name==='input3XX/kvs.txt').data;
  const records=kv.trim().split('\n').map(JSON.parse),mhj=JSON.parse(r.entries.find(e=>e.name==='input3XX/mhj.txt').data).v;
  const geometryHash=hash(kv),ram=r.audit.ram;
  if(reference)assert.equal(geometryHash,reference);else reference=geometryHash;
  assert.ok(ram.totalBytes<=ram.ramBytes);assert.equal(ram.matrixBytes,4*ram.rows*ram.cols);
  let net=0,maxCurrentError=0,maxDensityError=0,actualEO=0,minArea=Infinity;
  const visitedJ=new Set();
  const currents=new Map();
  for(const a of r.audit.mapping){
    const k=records[a.kv-1],p=[0,2,6,4].map(i=>k.geo.slice(i*3+1,i*3+3));
    if(p[3].every((x,j)=>x===p[2][j]))p.pop();
    assert.equal(k.sym.kya,0);assert.ok(a.local<=k.sym.ls&&a.azimuth<=k.sym.as);
    assert.ok(Math.abs(a.angleDeg-(a.local-1)*k.sym.yl-(a.azimuth-1)*k.sym.ya)<1e-10);
    const cells=subdivideSection(p.map(v=>rotateSection(v,a.angle)),k.dp[1],k.dp[2]);actualEO+=cells.length;
    for(const c of cells){assert.ok(c.valid);assert.ok(c.minEdge>=opts.minEdge*(1-1e-9));minArea=Math.min(minArea,c.area);}
    if(k.targ!==2)continue;
    let I=0;for(const [i,c] of cells.entries()){const slot=a.firstJ-1+i*a.jStride;assert.ok(slot>=0&&slot<ram.NJ&&!visitedJ.has(slot));visitedJ.add(slot);const j=mhj[slot];assert.ok(Number.isFinite(j));maxDensityError=Math.max(maxDensityError,Math.abs(j-a.density));I+=j*c.area;}
    currents.set(a.region,(currents.get(a.region)??0)+I);net+=I;
  }
  assert.equal(actualEO,ram.physicalEO);assert.equal(ram.independentEO,ram.physicalEO);assert.equal(visitedJ.size,ram.NJ);assert.equal(mhj.length,3*visitedJ.size);assert.equal(maxDensityError,0);
  assert.equal(r.audit.mapping.length,r.audit.geometry.images);assert.equal(records.reduce((n,k)=>n+k.sym.ls*k.sym.as*k.sym.ps,0),r.audit.geometry.images);
  for(const f of input.faces.filter(f=>f.kind==='current')){
    const target=f.current===null?f.density*f.area:f.current;
    maxCurrentError=Math.max(maxCurrentError,Math.abs(currents.get(f.id+1)-target));
  }
  assert.ok(maxCurrentError<1e-6);assert.ok(Math.abs(net)<1e-6);
  assert.equal(geom.symmetry.stage,'after-partition');
  assert.equal(geom.symmetry.physicalBlocks,geom.partition.totalBlocks);
  assert.ok(geom.symmetry.repeatingGroups>3&&records.length<r.audit.geometry.images);
  assert.ok(r.audit.geometry.images<=1530,'Physical-block regression');
  assert.equal(new Set(r.audit.mapping.map(a=>a.originalBlock)).size,r.audit.geometry.images);
  assert.ok(geom.symmetry.maxCoordinateResidual<=geom.symmetry.coverageToleranceMm/4);
  const maxAreaError=Math.max(...geom.partition.regions.map(f=>Math.abs(f.error)/f.area));
  const info={mode,file,geometryHash,regions:input.faces.length,physicalRegions:geom.partition.regions.length,KV:records.length,images:r.audit.geometry.images,appliedSectors:geom.partition.acceptedSectors,rejectedSectors:geom.partition.rejectedSectors,symmetry:{stage:geom.symmetry.stage,groups:geom.symmetry.repeatingGroups,rejected:geom.symmetry.rejectedGroups,maxCoordinateResidual:geom.symmetry.maxCoordinateResidual},decomposition:geom.partition.regions.filter(f=>f.blocks.length>1).map(f=>({region:f.id+1,blocks:f.blocks.length,method:f.method,detail:f.methodDetail})),triangularKV:geom.blocks.filter(b=>b.points.length===3).length,minParentQuality:geom.minQuality,maxBoundaryError:geom.partition.maxBoundaryError,maxAreaError,minArea,maxCurrentError,netCurrent:net,ram,geometrySeconds:(t1-t)/1000,exportSeconds:(t2-t1)/1000};
  results.push(info);console.error(`Mode ${mode}: ${r.summary}; I error ${maxCurrentError}`);
  if(out){const root=path.join(out,String(mode).padStart(2,'0'));fs.mkdirSync(root,{recursive:true});for(const e of r.entries){const dest=path.join(root,e.name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,e.data);}
    if(mode===1)fs.writeFileSync(path.join(out,'coverage.json'),JSON.stringify(geom.partition.regions));}
}
console.log(JSON.stringify({options:opts,results},null,2));
