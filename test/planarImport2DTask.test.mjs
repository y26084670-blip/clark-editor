import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readPlanarSource,preparePlanarGeometry,buildPlanarTask,orderSection,sectionQuality} from '../src/services/planarImport2D/task.js';
import {certifyGraph,partitionModel,certifyPartition} from '../src/services/planarImport2D/partition.js';
import {polygonArea,subdivideSection} from '../src/services/planarImport2D/geometry.js';
import {parseDxf} from '../src/services/planarImport2D/dxf.js';
const dxf=entities=>['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES',...entities.map(String),'0','ENDSEC','0','EOF',''].join('\n');
const poly=pts=>[0,'LWPOLYLINE',90,pts.length,70,1,...pts.flatMap(p=>[10,p[0],20,p[1]])];
const circle=r=>[0,'CIRCLE',10,0,20,0,40,r];
const fem=`[Format] = 4.0
[Frequency] = 0
[Depth] = 60
[LengthUnits] = millimeters
[ProblemType] = planar
[Coordinates] = cartesian
[PointProps] = 0
[BdryProps] = 0
[BlockProps] = 1
<BeginBlock>
<BlockName> = "Coil"
<Mu_x> = 1
<Mu_y> = 1
<BHPoints> = 0
<EndBlock>
[CircuitProps] = 1
<BeginCircuit>
<CircuitName> = "C"
<TotalAmps_re> = 10
<TotalAmps_im> = 0
<CircuitType> = 1
<EndCircuit>
[NumPoints] = 4
0 0 0 0
10 0 0 0
10 10 0 0
0 10 0 0
[NumSegments] = 4
0 1 -1 0 0 0
1 2 -1 0 0 0
2 3 -1 0 0 0
3 0 -1 0 0 0
[NumArcSegments] = 0
[NumHoles] = 0
[NumBlockLabels] = 1
5 5 1 0 1 0 0 4 0
`;
const opt={lengthX:60,targetEdge:5,ramGiB:1,reserveGiB:.125};
const records=(r,path)=>r.entries.find(e=>e.name===path).data.trim().split('\n').map(JSON.parse);
test('straight FEMM import: independent coarse block, dp, ampere turns and native storage',async()=>{
 const m=readPlanarSource(fem,'case.fem');const g=preparePlanarGeometry(m,{tolerance:.1,minEdge:1});
 assert.equal(g.blocks.length,1);assert.deepEqual(g.issues,[]);const r=await buildPlanarTask(g,opt),k=records(r,'input3XX/kvs.txt')[0],v=records(r,'input3XX/mhj.txt')[0].v;
 assert.equal(k.targ,2);assert.deepEqual(k.dp,[1,2,2]);assert.equal(v.length,12);assert.ok(v.slice(0,4).every(x=>Math.abs(x-.4)<1e-12));
 assert.equal(r.audit.ram.NJ,4);assert.equal(r.audit.ram.matrixBytes,0);assert.ok(r.entries.some(e=>e.name==='input3XX/_nogo.e3d'));
 assert.equal(r.entries.find(e=>e.name==='DOCS/reference/source.fem').data,fem);
 await assert.rejects(buildPlanarTask(g,{...opt,lengthX:20}),/чистого 2D/);
});
test('ANS preserves reference separately, no fabricated CLARK result',async()=>{
 const a=fem+'[Solution]\n4\n0 0 0 -1\n10 0 .01 -1\n10 10 .03 -1\n0 10 .02 -1\n2\n0 1 2 0 -1 -1 -1 .4\n0 2 3 0 -1 -1 -1 .4\n';
 const g=preparePlanarGeometry(readPlanarSource(a,'case.ans'),{tolerance:.1,minEdge:1}),r=await buildPlanarTask(g,opt);
 assert.equal(r.audit.referenceAvailable,true);assert.ok(!r.entries.some(e=>e.name.startsWith('output3XX/')));assert.equal(r.entries.find(e=>e.name==='DOCS/reference/source.ans').data,a);
});
test('DXF frame retains selected annulus, no invented magnetic sources',async()=>{
 const m=readPlanarSource(dxf([...poly([[0,0],[20,0],[20,20],[0,20]]),...poly([[5,5],[15,5],[15,15],[5,15]])]),'frame.dxf');
 const face=m.faces.find(x=>Math.abs(x.area-300)<1e-9);assert.ok(face);const g=preparePlanarGeometry(m,{tolerance:.1,minEdge:1,selectedFaces:[face.id]});assert.equal(g.partition.regions.length,1);assert.ok(g.blocks.length<=4);assert.deepEqual(g.issues,[]);
 const r=await buildPlanarTask(g,opt);assert.ok(records(r,'input3XX/kvs.txt').every(k=>k.xapName===''&&k.targ===0));assert.equal(r.audit.ram.scenario,true);assert.equal(r.audit.ram.matrixBytes,36*r.audit.ram.physicalEO**2);
});
test('circle and annulus preserve analytic area with shared polygons',()=>{
 const m=parseDxf(dxf([...circle(10),...circle(4)]));const r=partitionModel(m,{tolerance:.2});assert.equal(r.regions.length,2);for(const q of r.regions)assert.ok(Math.abs(q.error)<1e-7);assert.ok(r.maxBoundaryError<=.2);
});
test('reject unsplit intersection and unsupported physics',()=>{
 assert.throws(()=>readPlanarSource(dxf([...poly([[0,0],[5,0],[5,5],[0,5]]),...poly([[3,2],[8,2],[8,7],[3,7]])]),'cross.dxf'),/intersection/);
 assert.throws(()=>readPlanarSource(fem.replace('<Mu_y> = 1','<Mu_y> = 2'),'bad.fem'),/физика/);
});
test('poor transverse geometry must block export',async()=>{
 const m=readPlanarSource(dxf(poly([[0,0],[40,0],[40,.2],[0,.2]])),'thin.dxf'),g=preparePlanarGeometry(m,{tolerance:.1,minEdge:1,selectedFaces:[m.faces[0].id]});assert.ok(g.issues.length);await assert.rejects(buildPlanarTask(g,{...opt,lengthX:100}),/качества|ребро/);
});

test('oriented edge certificate detects a gap with an equal-area overlap and accepts T junctions',()=>{
 const p=[[0,0],[4,0],[4,4],[0,4]],l=[[0,0],[2,0],[2,4],[0,4]],r0=[[2,0],[4,0],[4,2],[2,2]],r1=[[2,2],[4,2],[4,4],[2,4]];
 assert.equal(certifyPartition([p],[l,r0,r1]),true);
 assert.throws(()=>certifyPartition([p],[l,l]),/coverage/);
});
test('short-base ordering of a wedge preserves geometry and allows longitudinal refinement',()=>{
 const p=[[0,0],[100,0],[100,8]],q=orderSection(p);assert.equal(polygonArea(p),polygonArea(q));
 assert.ok(subdivideSection(q,1,5).every(c=>c.valid&&c.minEdge>=1&&sectionQuality(c.points)>=.05));
});
test('area-conserving local quality refinement of a narrow but feasible strip',async()=>{
 const m=readPlanarSource(dxf(poly([[0,0],[40,0],[40,.2],[0,.2]])),'strip.dxf');
 const g=preparePlanarGeometry(m,{tolerance:.1,minEdge:.1,selectedFaces:[m.faces[0].id]});
 assert.deepEqual(g.issues,[]);assert.ok(Math.abs(g.blocks.reduce((a,b)=>a+polygonArea(b.points),0)-8)<1e-8);
 assert.equal(certifyPartition(g.partition.regions[0].loops,g.partition.regions[0].blocks),true);
 const r=await buildPlanarTask(g,{...opt,lengthX:100});assert.ok(r.audit.ram.minEdge>=.1*(1-1e-9));
});
test('RAM budget checked on actual subdivisions; unattained target is reported',async()=>{
 const m=readPlanarSource(fem.replace('<Mu_x> = 1','<Mu_x> = 100').replace('<Mu_y> = 1','<Mu_y> = 100').replace('5 5 1 0 1 0 0 4 0','5 5 1 0 0 0 0 0 0'),'mag.fem');
 const g=preparePlanarGeometry(m,{tolerance:.1,minEdge:.1});
 const r=await buildPlanarTask(g,{lengthX:60,targetEdge:1,ramGiB:400/2**30,reserveGiB:0});
 assert.equal(r.audit.ram.targetReached,false);assert.ok(r.audit.ram.totalBytes<=400);assert.ok(r.audit.ram.blockedByRam>0);assert.ok(r.audit.ram.maxEdge>1);
});
