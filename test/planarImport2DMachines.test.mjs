import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {readPlanarSource,previewPlanarMachine,preparePlanarGeometry,buildPlanarTask} from '../src/services/planarImport2D/task.js';
import {expandRegionSymmetry} from '../src/services/solver/symmetryExpansion.js';
import {reconstructFaces} from '../src/services/planarImport2D/geometry.js';

const circle=(x,y,r)=>['0','CIRCLE','10',x,'20',y,'40',r];
function slotted(x,y,n) {
  const pitch=2*Math.PI/n, vertices=[];
  const add=(r,a,d)=>vertices.push('10',x+r*Math.cos(a),'20',y+r*Math.sin(a),'42',Math.tan(d/4));
  for(let i=0;i<n;i++){
    const start=i*pitch,b=start+.6*pitch,root=i===1?12:14;
    add(18,start,.6*pitch);add(18,b,0);add(root,b,.4*pitch);add(root,start+pitch,0);
  }
  return ['0','LWPOLYLINE','90',4*n,'70',1,...vertices];
}
function dxf(...entities) {
  return readPlanarSource(['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES',
    ...entities.flat(),'0','ENDSEC','0','EOF'].join('\n'),'motor.dxf');
}
function options(input,points,machine={}) {
  const graph=reconstructFaces(input.model),ids=points.map(p=>graph.faceAt(p).id);
  return {selectedFaces:ids,tolerance:.4,minEdge:.01,controls:{pairs:[ids],profile:'balanced',areaPercent:.35,
    localAreaPercent:.35,gapTolerance:.25},machine:{type:'rotating',rotor:'inner',angles:[0,7.5,94,-7,360,7.5],...machine}};
}
const exportSettings={lengthX:6000,targetEdge:25,ramGiB:1,reserveGiB:.125,allowOpenBoundary:true};
const records=(task,name)=>task.entries.find(f=>f.name==='input3XX/'+name+'.txt').data.trim().split('\n').map(JSON.parse);
const close=(a,b,tol=1e-7)=>assert.ok(Math.abs(a-b)<tol,a+' vs '+b);

test('unequal slot shapes stay separate, centered observation traverses a full circle in native symmetry',async()=>{
  const input=dxf(slotted(4,-3,5),circle(4,-3,23),circle(4,-3,33)),opt=options(input,[[4,-3],[34,-3]]);
  const plan=previewPlanarMachine(input,opt), side=plan.sides[0];
  assert.equal(side.slots.length,5);assert.equal(side.familyCount,2);assert.deepEqual(side.groups.map(g=>g.length),[5]);
  const g=preparePlanarGeometry(input,opt), m=g.machine;
  assert.deepEqual(m.anglesDeg,[0,7.5,94,353]);assert.deepEqual(m.regions,plan.regions);
  assert.ok(m.dimensions.some(r=>r.kind==='toothRoot'));assert.ok(m.dimensions.every(r=>r.error<=m.dimensionTolerance+1e-8));
  assert.ok(m.motion.rows.every(r=>r.missing===0 && r.minimumError<=.25 && r.workingMax<=.25));
  const task=await buildPlanarTask(g,exportSettings),tk=records(task,'tks')[0],s=tk.sym;
  const instances=expandRegionSymmetry({dr:tk.dr,symR0:s.r0,symVi:s.vi,symLs:s.ls,symYl:s.yl});
  assert.equal(instances.length,360);assert.equal(tk.geoType,2);assert.deepEqual(tk.dp,[1,2]);
  for(const {matrix:t} of instances) {
    const x=tk.geo[0],y=tk.geo[1],z=tk.geo[2];close(t[0]*x+t[4]*y+t[8]*z+t[12],0);
    close(Math.hypot(t[1]*x+t[5]*y+t[9]*z+t[13]-4,t[2]*x+t[6]*y+t[10]*z+t[14]+3),20.5);
  }
  assert.deepEqual([...new Set(records(task,'kvs').map(r=>r.take))].sort(),[1,2]);
});

test('outer eccentric rotor, exact minima and mid-gap observation at the real centre coordinates',async()=>{
  const input=dxf(circle(2,5,8),circle(4,5,12),circle(4,5,18)),opt=options(input,[[2,5],[20,5]],{rotor:'outer'});
  const g=preparePlanarGeometry(input,opt),m=g.machine;
  assert.equal(m.sides[0].role,'stator');assert.equal(m.sides[1].role,'rotor');close(m.movingCenter[0],4);
  for(const r of m.motion.rows) {close(r.sourceMinimum,2);assert.ok(r.minimumError<=.25);assert.equal(r.missing,0);}
  const task=await buildPlanarTask(g,exportSettings),tks=records(task,'tks');
  assert.equal(tks.length,360);
  for(let i=0;i<tks.length;i++) {
    const geo=tks[i].geo, next=tks[(i+1)%tks.length].geo;
    assert.equal(geo[0],0);assert.equal(geo[3],0);close(geo[4],next[1]);close(geo[5],next[2]);
    assert.ok(Math.hypot(geo[1]-2,geo[2]-5)>8 && Math.hypot(geo[1]-4,geo[2]-5)<12);
  }
});

test('general construction preserves independent import and validates ambiguous machine settings',()=>{
  const input=dxf(circle(0,0,7),circle(0,0,11),circle(0,0,16)),opt=options(input,[[0,0],[14,0]]);
  const general=preparePlanarGeometry(input,{...opt,machine:{type:'general'}});
  const previous=preparePlanarGeometry(input,{...opt,machine:undefined});
  assert.deepEqual(general,previous);
  for(const change of [{type:'invalid'},{rotor:'both'},{angles:[]},{angles:[NaN]},{pair:4},{dimensionTolerance:-1}]){
    assert.throws(()=>previewPlanarMachine(input,{...opt,machine:{...opt.machine,...change}}));
  }
  assert.throws(()=>preparePlanarGeometry(input,{...opt,controls:undefined}),/рабочий зазор/);
  const offset=dxf(circle(-7,0,2),circle(7,0,2)),bars=options(offset,[[-7,0],[7,0]]);
  assert.throws(()=>previewPlanarMachine(offset,bars),/круговые рабочие поверхности/);
});

test('TVV-320 builds certified rotor and stator families and exports independent windings and measured clearances',async()=>{
  const filename='TVV320_1.fem', input=readPlanarSource(fs.readFileSync(new URL('../public/geometry/'+filename,import.meta.url),'utf8'),filename);
  const pairs=[input.faces.filter(f=>f.kind==='magnetic').map(f=>f.id)];
  const opt={tolerance:1,minEdge:1,controls:{pairs,areaPercent:.1,localAreaPercent:.35,gapTolerance:.25,profile:'balanced'},
    machine:{type:'round-wound',angles:[0,1,5,90,180],dimensionTolerance:1}};
  const g=preparePlanarGeometry(input,opt),m=g.machine, [rotor,stator]=m.sides;
  assert.deepEqual(rotor.groups.map(a=>a.length),[18,18]);assert.equal(stator.slots.length,54);
  assert.equal(rotor.exceptionalIntervals.length,2);close(rotor.exceptionalIntervals[0].degrees,62.3076923077);
  assert.equal(m.windings.length,144);assert.ok(m.windings.every(w=>w.slot>0&&w.circuit&&w.turns));
  assert.equal(m.comparison.baseKV,142);assert.equal(g.blocks.length,69);
  const rotorLayouts=m.comparison.regions.find(r=>r.region===rotor.region);
  assert.ok(rotorLayouts.trials.some(t=>t.splitPoles));
  assert.ok(rotorLayouts.trials.some(t=>!t.splitPoles));
  assert.equal(rotorLayouts.accepted.splitPoles,false);
  assert.ok(m.comparison.regions.every(r=>r.chosen==='machine-families'));
  assert.ok(g.partition.regions.find(r=>r.id===stator.region-1).methodDetail.families.some(f=>f.uses===54));
  for(const r of m.motion.rows){close(r.sourceMinimum,95);assert.ok(r.missing===0&&r.minimumError<=.25&&r.workingMax<=.25);}
  assert.ok(m.motion.rows[1].minimumError>1e-8);close(m.motion.observation.radius,585);
  assert.equal(m.dimensions.filter(r=>r.kind==='toothRoot').length,90);
  const task=await buildPlanarTask(g,exportSettings),kvs=records(task,'kvs'),report=task.audit;
  assert.ok(report.ram.independentEO>0 && report.ram.totalBytes<=2**30);
  assert.equal(records(task,'tks')[0].sym.ls,360);
  const currents=records(task,'mhj')[0].v, ampereTurns=new Map();
  for(const r of report.mapping) {
    const group=m.regions.rotor.includes(r.region)?1:2;assert.equal(kvs[r.kv-1].take,group);
    if(r.firstJ){close(currents[r.firstJ-1],r.density);ampereTurns.set(r.region,(ampereTurns.get(r.region)??0)+r.area*r.density);}
  }
  for(const [id,total] of ampereTurns)close(total,input.faces[id-1].current,1e-7);
  assert.equal(ampereTurns.size,144);
});

test('structured TVV-320 exports symmetric whole EO, common outer radial schedules and independent currents at the same budget',async()=>{
  const name='TVV320_1.fem',input=readPlanarSource(fs.readFileSync(new URL('../public/geometry/'+name,import.meta.url),'utf8'),name);
  const g=preparePlanarGeometry(input,{tolerance:1,minEdge:1,layout:'structured',grid:exportSettings,
    controls:{pairs:[input.faces.filter(f=>f.kind==='magnetic').map(f=>f.id)],areaPercent:.1,localAreaPercent:.35,gapTolerance:.25,profile:'balanced'},
    machine:{type:'round-wound',angles:[0,1,5,90,180]}});
  const task=await buildPlanarTask(g,exportSettings),report=task.audit.ram,audit=report.grid;
  const regions=g.machine.sides.map(s=>s.region);
  assert.equal(audit.byKind.magnetic.triangles,0);assert.equal(audit.contactMismatches,0);
  assert.equal(audit.localMirrors.length,90);
  assert.ok([...audit.localMirrors,...audit.rotations,...audit.mirrors].every(m=>m.matched===m.total && m.total>0));
  assert.ok(audit.rotations.some(x=>x.region===regions[0] && Math.abs(x.angleDeg-180)<1e-6));
  const yoke=audit.bands.find(b=>b.region===regions[1]);assert.equal(yoke.rays,108);assert.equal(yoke.divisions.length,1);assert.equal(yoke.ringDivisions.length,1);
  assert.ok(report.totalBytes<=2**30);assert.ok(audit.byKind.magnetic.maxAspect<15);assert.ok(audit.byKind.magnetic.maxSkew<60);
  assert.ok(g.partition.structuredTrials.trials.length>1);assert.ok(g.blocks.length<g.physicalBlocks.length);
  assert.ok(g.constraints.chosen.widthBound<=.25);assert.ok(g.constraints.chosen.maxAreaPercent<=.1);
  const ampereTurns=new Map();
  for(const m of task.audit.mapping)if(m.firstJ)ampereTurns.set(m.region,(ampereTurns.get(m.region)??0)+m.area*m.density);
  assert.equal(ampereTurns.size,144);
  for(const [id,total] of ampereTurns)close(total,input.faces[id-1].current,1e-7);
  const kv=records(task,'kvs');assert.ok(kv.every(r=>r.dp[0]===1 && r.sym.kya===0));
  assert.ok(task.entries.some(f=>f.name==='input3XX/_2d.e3d'));
});
