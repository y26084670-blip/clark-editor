import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {preparePlanarGeometry,readPlanarSource,buildPlanarTask} from '../src/services/planarImport2D/task.js';

const circle=(x,y,r)=>['0','CIRCLE','10',x,'20',y,'40',r];
const contour=points=>['0','LWPOLYLINE','90',points.length,'70',1,...points.flatMap(([x,y])=>['10',x,'20',y])];
const rectangle=(x,y,w,h)=>contour([[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
function dxf(...entities) {
  const data=['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES',
    ...entities.flat(),'0','ENDSEC','0','EOF'].join('\n');
  return readPlanarSource(data,'test.dxf');
}
const limits={areaPercent:.35,localAreaPercent:.35,gapTolerance:.25};
const options=(faces,pairs,custom={})=>({selectedFaces:faces,minEdge:.01,tolerance:.4,controls:{...limits,pairs,...custom}});

test('parallel wedge, reverse pair, exact clearance and selected DXF faces',async()=>{
  const input=dxf(rectangle(0,0,10,2),contour([[0,5],[10,6],[10,9],[0,9]]));
  for(const pair of [[0,1],[1,0]]) {
    const geom=preparePlanarGeometry(input,options([0,1],[pair])),g=geom.constraints.gaps[0];
    assert.equal(geom.blocks.length,2);assert.equal(g.kind,'parallel');
    assert.equal(g.minimum,3);assert.equal(g.widthErrorBound,0);assert.equal(g.sourceMinimum,3);
    assert.equal(geom.constraints.chosen.maxAreaPercent,0);
  }
  const geom=preparePlanarGeometry(input,options([0,1],[[0,1]]));
  const task=await buildPlanarTask(geom,{lengthX:50,targetEdge:5,ramGiB:1,reserveGiB:.125});
  const record=JSON.parse(task.entries.find(e=>e.name==='DOCS/planar-import.json').data);
  assert.deepEqual(record.geometry.constraints,geom.constraints);
});

test('eccentric annulus found away from the origin, bounding working width and area of the unmeshed air',()=>{
  const input=dxf(circle(4,7,20),circle(7,7,25),circle(7,7,35));
  const geom=preparePlanarGeometry(input,options([0,2],[[2,0]],{localFaces:[1]}));
  const {gaps,regions,localRegions}=geom.constraints,g=gaps[0];
  assert.equal(g.kind,'radial');assert.ok(Math.abs(g.minimum-2)<1e-8);
  assert.ok(g.sample.workingCount===7200&&g.sample.missing===0);
  assert.ok(g.sample.workingMax>0&&g.sample.workingMax<=g.widthErrorBound+1e-8&&g.widthErrorBound<=.25);
  assert.ok(regions.every(r=>r.errorPercent<=.35));assert.equal(localRegions.length,1);
  assert.ok(Math.abs(localRegions[0].source-225*Math.PI)<1e-7);
  assert.ok(localRegions[0].errorPercent<=.35);assert.equal(geom.partition.regions.length,2);
});

test('curved separated bodies with no shared center keep the minimum on parallel sections',()=>{
  const input=dxf(circle(3,-4,2),circle(8,2,2));
  const geom=preparePlanarGeometry(input,options([0,1],[[0,1]],{gapTolerance:.3})),g=geom.constraints.gaps[0];
  assert.equal(g.kind,'parallel');assert.ok(Math.abs(g.minimum-(Math.hypot(5,6)-4))<4e-8);
  assert.ok(g.widthErrorBound>0&&g.widthErrorBound<=.3);
  assert.ok(geom.constraints.regions.every(r=>r.errorPercent<=.35));
});

test('validates chosen pairs and rejects contacts and intervening material',()=>{
  const input=dxf(rectangle(0,0,10,2),rectangle(0,6,10,2),rectangle(6,3,1,1));
  for(const pairs of [[[0,0]],[[0,1],[1,0]],[[0,7]]]) assert.throws(()=>preparePlanarGeometry(input,options([0,1],pairs)));
  assert.throws(()=>preparePlanarGeometry(input,options([0,1,2],[[0,1]])),/пересекает физическую область 3/);
  const concentric=dxf(circle(0,0,10),circle(0,0,15),circle(0,0,20));
  assert.throws(()=>preparePlanarGeometry(concentric,options([0,1],[[0,1]])),/контактируют/);
  assert.throws(()=>preparePlanarGeometry(input,options([0],[],{areaPercent:-1})));
  assert.throws(()=>preparePlanarGeometry(input,options([0],[],{localFaces:[50]})));
  const areaOnly=preparePlanarGeometry(input,options([0],[]));
  assert.equal(areaOnly.constraints.gaps.length,0);assert.equal(areaOnly.blocks.length,1);
});

test('checks adjacent clearances independently and detects a third ring within a radial gap',()=>{
  const bars=dxf(rectangle(0,0,10,2),rectangle(0,5,10,2),rectangle(0,12,10,2));
  const geom=preparePlanarGeometry(bars,options([0,1,2],[[1,0],[1,2]]));
  assert.deepEqual(geom.constraints.gaps.map(g=>g.minimum),[3,5]);
  assert.deepEqual(geom.constraints.gaps.map(g=>g.widthErrorBound),[0,0]);
  const rings=dxf(...[10,12,13,15,20].map(r=>circle(4,-3,r)));
  assert.throws(()=>preparePlanarGeometry(rings,options([0,2,4],[[0,4]])),/пересекает физическую область 3/);
});

test('TVV-320 detects both slotted working surfaces and exports the requested 144-KV profile',async()=>{
  const src=new URL('../public/geometry/TVV320_1.fem',import.meta.url);
  const input=readPlanarSource(fs.readFileSync(src,'utf8'),'TVV320_1.fem');
  const pair=input.faces.filter(f=>f.kind==='magnetic').map(f=>f.id);
  const geom=preparePlanarGeometry(input,{tolerance:1,minEdge:1,controls:{
    gapTolerance:.25,areaPercent:.1,localAreaPercent:.35,pairs:[pair],profile:'gap'}});
  const audit=geom.constraints,g=audit.gaps[0];
  assert.deepEqual(geom.issues,[]);assert.equal(audit.regions.length,146);assert.equal(audit.pockets.length,90);
  assert.equal(audit.chosen.KV,144);assert.equal(audit.chosen.images,1613);
  assert.ok(Math.abs(g.minimum-95)<1e-8);assert.ok(g.widthErrorBound<.167);
  assert.ok(g.sample.workingMax<=g.widthErrorBound);assert.ok(g.sample.openingMax>.9);
  assert.ok(audit.regions.every(r=>r.errorPercent<=.1));assert.ok(audit.pockets.every(r=>r.errorPercent<=.35));
  const task=await buildPlanarTask(geom,{lengthX:6000,targetEdge:25,ramGiB:1,reserveGiB:.125,allowOpenBoundary:true});
  assert.equal(task.audit.ram.independentEO,7987);assert.equal(task.audit.geometry.KV,144);
  assert.equal(task.entries.find(e=>e.name==='input3XX/kvs.txt').data.trim().split('\n').length,144);
});
