import {test} from 'node:test';
import assert from 'node:assert/strict';
import {equalAreaArcFacet,polygonArea} from '../src/services/planarImport2D/geometry.js';
import {rotateSection} from '../src/services/planarImport2D/symmetry.js';
import {packPartitionSymmetry} from '../src/services/planarImport2D/postPartitionSymmetry.js';
import {annularBandCandidates,certifyPartition} from '../src/services/planarImport2D/partition.js';
import {transverseQuality} from '../src/services/planarImport2D/qualityPartition.js';

test('area-preserving arc facet bound covers radial extrema, including interior projection',()=>{
  for(const r of [0.1,10,1295])for(const s of [.0001,.02,.4,Math.PI/2]){
    const f=equalAreaArcFacet(r,s),q=s/2,a=[r*Math.cos(q),-r*Math.sin(q)],b=[r*Math.cos(q),r*Math.sin(q)],p=[r*Math.cos(q)+f.offset,0];
    assert.ok(Math.abs(polygonArea([[0,0],a,p,b])-r*r*s/2)<=Math.max(1e-11,r*r*s*1e-12));
    for(const v of [a,b])for(let i=0;i<=200;i++){
      const t=i/200,x=v.map((z,j)=>z+t*(p[j]-z));
      assert.ok(Math.abs(Math.hypot(...x)-r)<=f.bound+128*Number.EPSILON*r);
    }
    assert.ok(f.bound<=f.offset+2*r*Math.sin(s/4)**2+128*Number.EPSILON*r);
    assert.deepEqual(equalAreaArcFacet(r,-s),f);
  }
});
const material={kind:'magnetic',material:{id:1}};
const block=(points,region,index,type=material)=>({points,region,index,type,quality:transverseQuality(points)});
const outer=[[-10,-10],[10,-10],[10,10],[-10,10]],inner=[[-4,-4],[-4,4],[4,4],[4,-4]];
const base=[[-10,-10],[10,-10],[4,-4],[-4,-4]];
test('post-partition compression finds repeated blocks inside a single physical region',()=>{
  const raw=Array.from({length:4},(_,i)=>block(base.map(p=>rotateSection(p,i*Math.PI/2)),0,i));
  const result=packPartitionSymmetry(raw,[{id:0,loops:[outer,inner]}]);
  assert.equal(result.symmetry.physicalBlocks,4);assert.equal(result.blocks.length,1);
  assert.equal(result.blocks[0].sym.kya,0);assert.equal(result.physicalBlocks.length,4);
  assert.equal(new Set(result.physicalBlocks.map(x=>x.originalBlock)).size,4);
  assert.ok(certifyPartition([outer,inner],result.physicalBlocks.map(x=>x.points)));
});
test('geometric packing must preserve material identity and independent editability',()=>{
  const p=[[20,-2],[24,-2],[24,2],[20,2]],q=p.map(x=>rotateSection(x,Math.PI/2));
  const regions=[{id:0,loops:[p]},{id:1,loops:[q]}],raw=[block(p,0,0),block(q,1,0,{kind:'magnetic',material:{id:2}})];
  assert.equal(packPartitionSymmetry(raw,regions).blocks.length,2);
  raw[1].type=material;
  assert.equal(packPartitionSymmetry(raw,regions,{enabled:false}).blocks.length,2);
  assert.equal(packPartitionSymmetry(raw,regions).blocks.length,1);
});
test('near matches may not move the original physical interfaces',()=>{
  const p=[[20,-2],[24,-2],[24,2],[20,2]],q=p.map(x=>rotateSection(x,Math.PI/2));
  q[0]=[q[0][0]+5e-8,q[0][1]];
  const regions=[{id:0,loops:[p]},{id:1,loops:[q]}],raw=[block(p,0,0),block(q,1,0)];
  const result=packPartitionSymmetry(raw,regions);
  assert.equal(result.blocks.length,2);assert.equal(result.physicalBlocks.length,2);
  assert.deepEqual(result.physicalBlocks[1].points,q);
});
test('internal annular cuts preserve the original polygonal area without requiring symmetry',()=>{
  const make=(r,n,cw)=>Array.from({length:n},(_,i)=>rotateSection([r*(1+.01*Math.sin(i)),0],(cw?-1:1)*2*Math.PI*i/n));
  const loops=[make(100,96,false),make(15,24,true)],trials=annularBandCandidates(loops,1);
  assert.ok(trials.length);
  const area=loops.reduce((a,p)=>a+polygonArea(p),0);
  for(const t of trials)assert.ok(Math.abs(t.parts.flat().reduce((a,p)=>a+polygonArea(p),0)-area)<1e-8);
  assert.equal(annularBandCandidates([loops[0]],1).length,0);
  assert.equal(annularBandCandidates([loops[0],loops[1].map(p=>[p[0]+90,p[1]])],1).length,0);
});
