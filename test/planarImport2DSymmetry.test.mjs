import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readPlanarSource,preparePlanarGeometry,buildPlanarTask} from '../src/services/planarImport2D/task.js';
import {rotateSection,discoverPlanarSymmetry} from '../src/services/planarImport2D/symmetry.js';
import {reconstructFaces,subdivideSection} from '../src/services/planarImport2D/geometry.js';
const angles=[0,Math.PI/6,Math.PI,7*Math.PI/6],turns=[3,5,-3,-5];
const base=[[20,-1.5],[24,-1.5],[24,1.5],[20,1.5]];
function source(current=11,{alter=false,differentCircuit=false,halfShift=0}={}){
 const positions=angles.map((a,i)=>i<2?a:a+halfShift);
 const points=positions.flatMap((a,i)=>base.map((p,j)=>{const q=rotateSection(p,a);if(alter&&i===3&&j===0)q[0]+=.001;return q;}));
 const labels=positions.map((a,i)=>[...rotateSection([22,0],a),1,0,differentCircuit&&i===2?2:1,0,0,turns[i],0]);
 return ['[Format] = 4.0','[Frequency] = 0','[Depth] = 160','[LengthUnits] = millimeters','[ProblemType] = planar','[Coordinates] = cartesian','[PointProps] = 0','[BdryProps] = 0','[BlockProps] = 1','<BeginBlock>','<BlockName> = "Coil"','<Mu_x> = 1','<Mu_y> = 1','<BHPoints> = 0','<EndBlock>','[CircuitProps] = 2',
 ...[current,17].flatMap((a,i)=>['<BeginCircuit>','<CircuitName> = "C'+i+'"','<TotalAmps_re> = '+a,'<TotalAmps_im> = 0','<CircuitType> = 1','<EndCircuit>']),
 '[NumPoints] = '+points.length,...points.map(p=>[...p,0,0].join(' ')),'[NumSegments] = '+points.length,...points.map((_,i)=>[i,4*Math.floor(i/4)+(i+1)%4,-1,0,0,0].join(' ')),'[NumArcSegments] = 0','[NumHoles] = 0','[NumBlockLabels] = '+labels.length,...labels.map(l=>l.join(' ')),''].join('\n');
}
const opt={tolerance:.1,minEdge:.1,lengthX:160,targetEdge:1.6,ramGiB:1,reserveGiB:.125};
const records=(r,path)=>r.entries.find(e=>e.name===path).data.trim().split('\n').map(JSON.parse);
test('equal angular gaps have the same representative on either side of round-off',()=>{
 for(const halfShift of [-1e-12, 0, 1e-12]){
   const input=readPlanarSource(source(11,{halfShift}),'case.fem');
   const {groups}=preparePlanarGeometry(input,opt).symmetry;
   assert.equal(groups.length,1);
   assert.equal(groups[0].representativeBlock,0);
   assert.deepEqual(groups[0].images.map(i=>i.originalBlock),[0,2,1,3]);
 }
});
test('recognize partial local pitch and geometric azimuthal copies after partition; preserve every independent J',async()=>{
 const input=readPlanarSource(source(),'case.fem'),g=preparePlanarGeometry(input,opt),s=g.symmetry;
 assert.equal(s.stage,'after-partition');assert.equal(s.physicalBlocks,4);assert.equal(s.representativeBlocks,1);
 const group=s.groups[0];assert.equal(group.sym.ls,2);assert.equal(group.sym.as,2);assert.equal(group.sym.kya,0);
 assert.ok(Math.abs(group.sym.yl-30)<1e-9);assert.equal(group.sym.ya,180);assert.equal(group.signedCandidate,-1);
 assert.deepEqual(g.issues,[]);assert.equal(g.blocks.length,1);assert.equal(g.physicalBlocks.length,4);
 const r=await buildPlanarTask(g,opt),k=records(r,'input3XX/kvs.txt')[0],v=records(r,'input3XX/mhj.txt')[0].v,seen=new Set();
 assert.equal(k.sym.kya,0);assert.equal(k.sym.ls*k.sym.as,4);assert.equal(r.audit.ram.NJ,r.audit.ram.physicalEO);
 for(const a of r.audit.mapping){
   const p=[0,2,6,4].map(i=>k.geo.slice(i*3+1,i*3+3)).map(p=>rotateSection(p,a.angle));
   const cells=subdivideSection(p,k.dp[1],k.dp[2]);let I=0;
   cells.forEach((c,i)=>{const j=a.firstJ-1+i*a.jStride;assert.ok(!seen.has(j));seen.add(j);I+=v[j]*c.area;});
   assert.ok(Math.abs(I-input.faces.find(f=>f.id===a.region-1).current)<1e-9);
 }
 assert.equal(seen.size,r.audit.ram.NJ);assert.equal(v.length,3*seen.size);
 const changed=await buildPlanarTask(preparePlanarGeometry(readPlanarSource(source(-13),'case.fem'),opt),opt);
 assert.deepEqual(records(r,'input3XX/kvs.txt'),records(changed,'input3XX/kvs.txt'));
 assert.notDeepEqual(v,records(changed,'input3XX/mhj.txt')[0].v);
});
test('symbolic signs are not inferred from a zero-current snapshot or different circuits',()=>{
 const a=preparePlanarGeometry(readPlanarSource(source(0,{differentCircuit:true}),'case.fem'),opt).symmetry.groups[0];
 assert.equal(a.images.length,4);assert.equal(a.signedCandidate,null);assert.equal(a.sym.kya,0);
});
test('CAD approximation tolerance cannot authorize merging noncongruent analytical regions',()=>{
 const input=readPlanarSource(source(11,{alter:true}),'case.fem'),g=preparePlanarGeometry(input,opt);
 assert.ok(g.blocks.length>1);assert.equal(g.physicalBlocks.length,4);
 assert.equal(new Set(g.physicalBlocks.map(i=>i.originalBlock)).size,4);
});
test('concentric analytic circle loops are continuously invariant, regardless of arc endpoint positions',()=>{
 const model={points:[],edges:[]};
 for(const [r,n,phase] of [[10,3,.17],[4,5,.24]]){
   const start=model.points.length;
   for(let j=0;j<n;j++){const a=phase+2*Math.PI*j/n;model.points.push([r*Math.cos(a),r*Math.sin(a)]);model.edges.push({a:start+j,b:start+(j+1)%n,sweep:2*Math.PI/n});}
 }
 const graph=reconstructFaces(model),meta=graph.faces.map(f=>({id:f.id,kind:'magnetic',material:{id:1}}));
 const s=discoverPlanarSymmetry(model,graph,meta);
 assert.equal(s.self.length,2);assert.ok(s.self.every(x=>x.continuous));assert.equal(s.groups.length,2);
});
test('DXF unassigned rotational copies remain separately editable',()=>{
 const pts=angles.slice(0,2).map(a=>base.map(p=>rotateSection(p,a)));
 const dxf=['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES',...pts.flatMap(p=>['0','LWPOLYLINE','90','4','70','1',...p.flatMap(v=>['10',String(v[0]),'20',String(v[1])])]),'0','ENDSEC','0','EOF',''].join('\n');
 const input=readPlanarSource(dxf,'case.dxf'),g=preparePlanarGeometry(input,{...opt,selectedFaces:input.faces.map(f=>f.id)});
 assert.equal(g.symmetry.enabled,false);assert.equal(g.symmetry.repeatingGroups,0);assert.equal(g.blocks.length,2);
});
