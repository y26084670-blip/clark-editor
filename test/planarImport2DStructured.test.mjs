import test from 'node:test';
import assert from 'node:assert/strict';
import {readPlanarSource,preparePlanarGeometry,buildPlanarTask} from '../src/services/planarImport2D/task.js';
import {cellMetrics,gridAudit,structuredDiscretize} from '../src/services/planarImport2D/structuredDiscretization.js';
import {contourAxes,pairedWalls,reflection} from '../src/services/planarImport2D/contourSymmetry.js';
import {reconstructFaces} from '../src/services/planarImport2D/geometry.js';

const grid={targetEdge:2,ramGiB:1,reserveGiB:.125};
const input=(...entities)=>readPlanarSource(['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES',
  ...entities.flat(),'0','ENDSEC','0','EOF'].join('\n'),'piece.dxf');
const lineLoop=points=>['0','LWPOLYLINE','90',points.length,'70',1,...points.flatMap(([x,y])=>['10',x,'20',y])];
const circ=(x,y,r)=>['0','CIRCLE','10',x,'20',y,'40',r];
const options={tolerance:.2,minEdge:.01,layout:'structured',grid};

test('source reflection merges subdivided straight edges and checks curved walls and holes',()=>{
  const shape=input(lineLoop([[1,2],[4,2],[9,2],[9,7],[1,7]]),circ(3,4.5,.6),circ(7,4.5,.6));
  const face=reconstructFaces(shape.model).faces.find(f=>f.holes.length===2),axes=contourAxes(shape.model,face);
  assert.equal(axes.angles.length,2);
  assert.ok(Math.hypot(axes.center[0]-5,axes.center[1]-4.5)<1e-7);
  const e={p:[1,2],q:[2,4],sweep:.45}, mirror=reflection([3,1],Math.PI/2);
  const f={p:mirror(e.q),q:mirror(e.p),sweep:e.sweep};
  assert.equal(pairedWalls([e],[f],[3,1],Math.PI/2),true);
  assert.equal(pairedWalls([e],[{...f,sweep:-.45}],[3,1],Math.PI/2),false);
  const skew=input(lineLoop([[1,2],[9,2],[9,7],[1,7]]),circ(3,3,.6));
  const asymmetric=reconstructFaces(skew.model).faces.find(x=>x.holes.length);
  assert.equal(contourAxes(skew.model,asymmetric).angles.length,0);
});

test('general translated T contour retains the actual polygons under reflection',async()=>{
  const model=input(lineLoop([[5,2],[9,2],[9,9],[13,9],[13,12],[1,12],[1,9],[5,9]]));
  const g=preparePlanarGeometry(model,{...options,selectedFaces:[0]});
  const task=await buildPlanarTask(g,{...grid,lengthX:100});
  assert.ok(task.audit.ram.grid.mirrors.length>0);
  assert.ok(task.audit.ram.grid.mirrors.every(r=>r.total>0&&r.total===r.matched));
  assert.equal(task.audit.ram.grid.contactMismatches,0);
  assert.ok(task.entries.some(e=>e.name==='input3XX/_2d.e3d'));
  await assert.rejects(buildPlanarTask(g,{...grid,targetEdge:4,lengthX:100}),/Перестройте/);
});

test('concentric circular arcs use the common polygonal tracks of the actual two contours',()=>{
  const model=input(circ(3,5,7),circ(3,5,12));
  const id=reconstructFaces(model.model).faceAt([13,5]).id;
  const g=preparePlanarGeometry(model,{...options,selectedFaces:[id]});
  assert.equal(g.partition.regions[0].method,'structured-annulus');
  assert.equal(g.discretization.report.grid.all.triangles,0);
  assert.equal(g.discretization.report.grid.contactMismatches,0);
  assert.ok(g.discretization.report.grid.mirrors.every(r=>r.matched===r.total));
});

const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
test('partial contacts get integral common schedules, including the end points on a long side',()=>{
  const geom={minEdge:.05,blocks:[rect(0,0,4,4),rect(4,0,4,1),rect(4,1,4,3)].map((p,i)=>({
    points:p,type:{kind:'magnetic'},images:[{region:i,points:p}]})),partition:{regions:[{id:0},{id:1},{id:2}]}};
  const counts=(_,d)=>{const n=d.reduce((sum,[u,v])=>sum+u*v,0);return {physicalEO:n,matrixBytes:16*n*n};};
  const {ds,report}=structuredDiscretize(geom,2,1e7,0,counts,.05,1e4);
  assert.equal(ds[0][1],4*ds[1][1]);assert.equal(ds[2][1],3*ds[1][1]);
  assert.equal(report.grid.partialContacts,2);assert.equal(report.grid.contactMismatches,0);
  assert.ok(gridAudit(geom,[[1,3],[1,1],[1,2]],2).contactMismatches>0);
  assert.throws(()=>structuredDiscretize(geom,2,20,0,counts,.05,1e4),/RAM/);
});

test('centroid offset uses the native bilinear centre and the true area centroid',()=>{
  const m=cellMetrics([[0,0],[3,0],[1,2],[1,2]],[1.25,1]);
  assert.equal(m.triangle,true);assert.equal(m.area,3);
  assert.ok(Math.abs(m.centerOffset-Math.hypot(1.25-4/3,1-2/3)/Math.sqrt(3))<1e-12);
});


test('symmetric raised trapezoid keeps a local reflection on an asymmetric body',()=>{
  const model=input(lineLoop([[0,0],[12,0],[14,2],[13,5],[9,5],[8,9],[5,9],[4,5],[0,5]]));
  const g=preparePlanarGeometry(model,{...options,selectedFaces:[0]});
  const region=g.partition.regions[0];
  assert.equal(region.contourAxes.angles.length,0);
  assert.equal(region.method,'local-mirror-contour');
  const checked=g.discretization.report.grid.localMirrors;
  assert.ok(checked.length>0 && checked.every(m=>m.total>0 && m.matched===m.total));
});
