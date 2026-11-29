import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseDxf} from '../src/services/planarImport2D/dxf.js';
import {reconstructFaces,polygonArea} from '../src/services/planarImport2D/geometry.js';
import {rotateSection} from '../src/services/planarImport2D/symmetry.js';
import {sectorArcCounts,clipAnnularSector,splitSectorBands} from '../src/services/planarImport2D/sectorPartition.js';
import {partitionModel,certifyPartition} from '../src/services/planarImport2D/partition.js';

const dxf=radii=>['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES',...radii.flatMap(r=>['0','CIRCLE','10','0','20','0','40',String(r)]),'0','ENDSEC','0','EOF',''].join('\n');
const near=(a,b,tol=1e-7)=>assert.ok(Math.abs(a-b)<tol,a+' != '+b);
const ring=()=>{const model=parseDxf(dxf([40,10])),graph=reconstructFaces(model),face=graph.faces.find(f=>f.holes.length===1);return {model,graph,face};};
test('aligned circle facets preserve original arc endpoints and sector pitch',()=>{
 const {model,graph,face}=ring(),counts=sectorArcCounts(model,graph,[{region:face.id,order:6}],.5);
 assert.equal(counts.size,8);
 for(const l of [face.outer,...face.holes])assert.equal(l.edges.reduce((n,e)=>n+counts.get(e.id),0)%6,0);
});
test('representative annular sector and three bands cover the original polygon',()=>{
 const loop=(r,n,clockwise)=>Array.from({length:n},(_,i)=>rotateSection([r,0],(clockwise?-1:1)*2*Math.PI*i/n));
 const loops=[loop(40,24,false),loop(10,24,true)],phase=Math.PI/24,order=6;
 const wedge=clipAnnularSector(loops,phase,order);
 near(order*polygonArea(wedge),loops.reduce((s,p)=>s+polygonArea(p),0));
 const bands=splitSectorBands(loops,wedge,phase,order,[.1,.12]);
 assert.equal(bands.parts.length,3);near(bands.parts.reduce((s,p)=>s+polygonArea(p),0),polygonArea(bands.local));
 assert.ok(certifyPartition([bands.local],bands.parts));
});
test('regular annular sector is replicated only after full coverage certification',()=>{
 const {model,face}=ring(),result=partitionModel(model,{tolerance:.5,minBlockEdge:.1,minQuality:.05,selectedFaces:[face.id],sectorGroups:[{region:face.id,order:6}]});
 assert.equal(result.acceptedSectors.length,1);assert.equal(result.rejectedSectors.length,0);
 const r=result.regions[0],s=result.acceptedSectors[0];
 assert.equal(r.blocks.length,s.KV*6);assert.equal(s.sym.ls,6);assert.equal(s.sym.kya,0);
 assert.ok(certifyPartition(r.loops,r.blocks));
 near(r.blocks.reduce((v,p)=>v+polygonArea(p),0),face.area);
});
test('failed sector cannot change the prior polygonization of a disk',()=>{
 const model=parseDxf(dxf([40])),face=reconstructFaces(model).faces[0],opts={tolerance:.5,minBlockEdge:.1,minQuality:.05,selectedFaces:[face.id]};
 const baseline=partitionModel(model,opts),trial=partitionModel(model,{...opts,sectorGroups:[{region:face.id,order:6}]});
 assert.equal(trial.acceptedSectors.length,0);assert.equal(trial.rejectedSectors.length,1);assert.equal(trial.alignedCircleArcs,0);
 assert.deepEqual(trial.regions,baseline.regions);
});
