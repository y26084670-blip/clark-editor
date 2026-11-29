// Compress only the already accepted physical blocks. The physical geometry
// is the invariant, not the number of KV. Every native image retains its own
// source slots and its original region/material association (kya=0).
import {convexSection,polygonArea} from './geometry.js';
import {transverseQuality} from './qualityPartition.js';
import {discoverPlanarSymmetry,rotateSection} from './symmetry.js';
import {certifyPartition} from './partition.js';

const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const identity=()=>({ls:1,yl:0,as:1,ya:0,kya:0});
function residual(a,b){
  if(a.length!==b.length)return Infinity;
  let v=Infinity;
  for(let k=0;k<a.length;k++)v=Math.min(v,Math.max(...a.map((p,i)=>dist(p,b[(i+k)%b.length]))));
  return v;
}
const minEdge=p=>Math.min(...p.map((a,i)=>dist(a,p[(i+1)%p.length])));
const physical=(b,id,points,local,azimuth,angle,angleDeg)=>({
  region:b.region,type:b.type,points,originalBlock:id,originalIndex:b.index,local,azimuth,angle,angleDeg
});

export function packPartitionSymmetry(raw,regions,{enabled=true,tol=1e-7,coverageTol=1e-8,minBlockEdge=1,minQuality=.05}={}){
  if(!(tol>0&&coverageTol>0&&Number.isFinite(tol)&&Number.isFinite(coverageTol)))throw Error('Invalid symmetry tolerance');
  const single=i=>({...raw[i],originalBlock:i,sym:identity(),images:[physical(raw[i],i,raw[i].points,1,1,0,0)],residual:0,signedCandidate:null});
  const rejectedGroups=[];
  let packs;
  if(enabled){
    const points=[],faces=[],metadata=[];
    for(const [id,b] of raw.entries()){
      const start=points.length,area=polygonArea(b.points);points.push(...b.points);
      faces.push({id,area,outer:{area,edges:b.points.map((_,j)=>({a:start+j,b:start+(j+1)%b.points.length,sweep:0}))},holes:[]});
      metadata.push({...b.type,id,area});
    }
    const discovery=discoverPlanarSymmetry({points},{faces},metadata,{tol});
    const seen=new Set();packs=[];
    for(const g of discovery.groups){
      for(const im of g.images){
        if(!raw[im.region]||seen.has(im.region))throw Error('Duplicate or missing original block in symmetry discovery');
        seen.add(im.region);
      }
      if(g.images.length===1){packs.push(single(g.images[0].region));continue;}
      try{
        const rep=raw[g.representative],sym={...g.sym,kya:0},slots=new Set();
        if(sym.ls*sym.as!==g.images.length)throw Error('Native image count mismatch');
        let maxResidual=0;
        const images=g.images.map(i=>{
          const b=raw[i.region],slot=(i.local-1)*sym.as+i.azimuth-1;
          if(i.local<1||i.local>sym.ls||i.azimuth<1||i.azimuth>sym.as||slots.has(slot)||
            Math.abs(i.angleDeg-(i.local-1)*sym.yl-(i.azimuth-1)*sym.ya)>1e-9)throw Error('Invalid native image index');
          slots.add(slot);
          if(rep.type.kind!==b.type.kind||rep.type.material?.id!==b.type.material?.id)throw Error('Material/source mismatch');
          const q=i.angle?rep.points.map(p=>rotateSection(p,i.angle)):rep.points;
          const e=residual(q,b.points);
          // Discovery tolerance is not permission to move physical interfaces.
          // Require a stricter tolerance for native reconstruction.
          if(e>Math.min(tol,coverageTol/4)||!convexSection(q)||minEdge(q)<minBlockEdge*(1-1e-9)||transverseQuality(q)<minQuality)
            throw Error('Rotated block exceeds reconstruction or quality tolerance');
          maxResidual=Math.max(maxResidual,e);
          return physical(b,i.region,q,i.local,i.azimuth,i.angle,i.angleDeg);
        });
        images.sort((a,b)=>a.local-b.local||a.azimuth-b.azimuth);
        packs.push({...rep,originalBlock:g.representative,images,sym,residual:maxResidual,signedCandidate:g.signedCandidate});
      }catch(e){
        rejectedGroups.push({representativeBlock:g.representative,reason:e.message});
        packs.push(...g.images.map(i=>single(i.region)));
      }
    }
    if(seen.size!==raw.length)throw Error('Not all physical blocks were represented');
  }else packs=raw.map((_,i)=>single(i));

  function certify(ps){
    const byRegion=new Map(),seen=new Set();
    for(const b of ps)for(const im of b.images){
      if(seen.has(im.originalBlock))throw Error('Duplicate physical block');
      seen.add(im.originalBlock);
      if(!byRegion.has(im.region))byRegion.set(im.region,[]);
      byRegion.get(im.region).push(im.points);
    }
    if(seen.size!==raw.length||byRegion.size!==regions.length)throw Error('Physical block count or region mapping mismatch');
    const failures=[];
    for(const r of regions)try{certifyPartition(r.loops,byRegion.get(r.id)??[],coverageTol);}
    catch(e){failures.push({region:r.id,reason:e.message});}
    return failures;
  }
  let failures=certify(packs);
  if(failures.length){
    const bad=new Set(failures.map(f=>f.region));
    packs=packs.flatMap(b=>{
      if(b.images.length===1||!b.images.some(i=>bad.has(i.region)))return [b];
      rejectedGroups.push({representativeBlock:b.originalBlock,reason:'Expanded region coverage mismatch'});
      return b.images.map(i=>single(i.originalBlock));
    });
    failures=certify(packs);
  }
  if(failures.length){
    rejectedGroups.push({reason:'Whole packing reverted after coverage mismatch'});
    packs=raw.map((_,i)=>single(i));failures=certify(packs);
    if(failures.length)throw Error('Original partition coverage failed');
  }
  packs.sort((a,b)=>a.originalBlock-b.originalBlock);
  const physicalBlocks=packs.flatMap(b=>b.images.map(i=>({...i,index:i.originalIndex,quality:transverseQuality(i.points)})));
  const groups=packs.filter(b=>b.images.length>1).map(b=>({
    representativeBlock:b.originalBlock,representativeRegion:b.region,
    sym:b.sym,signedCandidate:b.signedCandidate,
    images:b.images.map(({originalBlock,originalIndex,region,local,azimuth,angle,angleDeg})=>({originalBlock,originalIndex,region,local,azimuth,angle,angleDeg}))
  }));
  return {blocks:packs,physicalBlocks,symmetry:{
    stage:'after-partition',enabled,axis:'global X',toleranceMm:tol,coverageToleranceMm:coverageTol,
    physicalBlocks:raw.length,representativeBlocks:packs.length,repeatingGroups:groups.length,
    groups,rejectedGroups,maxCoordinateResidual:packs.reduce((e,b)=>Math.max(e,b.residual),0)
  }};
}
