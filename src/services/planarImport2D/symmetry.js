// Analytical, geometry-only symmetry discovery before polygonization or meshing.
// All rotations are about global X (origin in the YZ section). A strict
// coordinate tolerance is independent of the CAD approximation tolerance.
// No equality of unknown fields is inferred from equality of shapes.
import {arcData} from './geometry.js';
const TAU=2*Math.PI, DEG=180/Math.PI;
const mod=a=>((a%TAU)+TAU)%TAU;
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const angle=p=>Math.atan2(p[1],p[0]);
const adist=(a,b)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
export const rotateSection=(p,a)=>[Math.cos(a)*p[0]-Math.sin(a)*p[1],Math.sin(a)*p[0]+Math.cos(a)*p[1]];
function describeLoop(loop,points,tol){
  const edges=loop.edges.map(e=>{const a=points[e.a],b=points[e.b],s=e.sweep||0;return {a,b,s,g:s?arcData(a,b,s):null};});
  const g=edges[0]?.g;
  const circle=g&&edges.every(e=>e.g&&dist(e.g.c,g.c)<=tol&&Math.abs(e.g.r-g.r)<=tol&&Math.sign(e.s)===Math.sign(g.sweep))&&
    Math.abs(Math.abs(edges.reduce((s,e)=>s+e.s,0))-TAU)*g.r<=tol;
  return {edges,area:loop.area,circle:circle?{c:g.c,r:g.r,sign:Math.sign(g.sweep)}:null};
}
function matchLoop(a,b,rot,tol){
  const tx=p=>rotateSection(p,rot);
  if(a.circle||b.circle)return !!a.circle&&!!b.circle&&a.circle.sign===b.circle.sign&&dist(tx(a.circle.c),b.circle.c)<=tol&&Math.abs(a.circle.r-b.circle.r)<=tol;
  const n=a.edges.length;if(n!==b.edges.length)return false;
  function edge(e,f){return dist(tx(e.a),f.a)<=tol&&dist(tx(e.b),f.b)<=tol&&!!e.g===!!f.g&&
    (!e.g||(dist(tx(e.g.c),f.g.c)<=tol&&Math.abs(e.g.r-f.g.r)<=tol&&Math.abs(e.s-f.s)*Math.max(e.g.r,f.g.r)<=tol));}
  for(let k=0;k<n;k++){if(!edge(a.edges[0],b.edges[k]))continue;
    if(a.edges.every((e,i)=>edge(e,b.edges[(i+k)%n])))return true;}
  return false;
}
function matchFace(a,b,rot,tol){
  if(a.holes.length!==b.holes.length||!matchLoop(a.outer,b.outer,rot,tol))return false;
  const used=new Set();
  for(const h of a.holes){const k=b.holes.findIndex((q,i)=>!used.has(i)&&matchLoop(h,q,rot,tol));if(k<0)return false;used.add(k);}
  return true;
}
function anchorOf(f,tol){
  const loops=[f.outer,...f.holes];
  for(let i=0;i<loops.length;i++){const l=loops[i];if(l.circle){if(Math.hypot(...l.circle.c)>tol)return {p:l.circle.c,loop:i};}
    else {const e=l.edges.find(e=>Math.hypot(...e.a)>tol);if(e)return {p:e.a,loop:i};}}
  return null; // concentric analytic circles: continuous rotational invariance
}
function rotations(a,b,tol,atol){
  const anchor=anchorOf(a,tol);
  if(!anchor)return matchFace(a,b,0,tol)?[0]:[];
  const al=[a.outer,...a.holes][anchor.loop],candidates=anchor.loop===0?[b.outer]:b.holes;
  const r=Math.hypot(...anchor.p),out=[];
  for(const l of candidates){
    if(!!al.circle!==!!l.circle||!al.circle&&al.edges.length!==l.edges.length)continue;
    for(const p of l.circle?[l.circle.c]:l.edges.map(e=>e.a)){
      if(Math.abs(Math.hypot(...p)-r)>tol)continue;
      let d=mod(angle(p)-angle(anchor.p));if(adist(d,0)<=atol)d=0;
      if(!out.some(x=>adist(x,d)<=atol)&&matchFace(a,b,d,tol))out.push(d);
    }
  }
  return out.sort((x,y)=>x-y);
}
function nativeGroup(runs,pitch,azStep,byId,tol){
  const ls=runs[0].length,as=runs.length,base=runs[0][0],rep=base.id;
  const images=[];
  for(let il=0;il<ls;il++)for(let ia=0;ia<as;ia++){
    const member=runs[ia][il],rotation=il*pitch+ia*azStep;
    if(!matchFace(byId.get(rep),byId.get(member.id),rotation,tol))return null;
    images.push({region:member.id,local:il+1,azimuth:ia+1,angle:rotation,angleDeg:rotation*DEG});
  }
  // Opposite/equal prescribed-current symbols can be candidates for a future
  // signed azimuthal representation. Never use snapshot values for the test.
  let signedCandidate=null;
  if(as>1&&images.every(i=>byId.get(i.region).meta.kind==='current')){
    for(const sign of [1,-1]){
      const ok=images.every(i=>{const t=byId.get(i.region).meta.label,b=byId.get(images[(i.local-1)*as].region).meta.label;
        return t?.circuit>0&&t.circuit===b?.circuit&&t.turns===b.turns*(sign===-1&&i.azimuth%2===0?-1:1);});
      if(ok&&(sign===1||as%2===0)){signedCandidate=sign;break;}
    }
  }
  return {representative:rep,images,sym:{ls,yl:ls>1?pitch*DEG:0,as,ya:as>1?azStep*DEG:0,kya:0},signedCandidate};
}
function packOrbit(members,byId,tol,atol){
  const single=m=>nativeGroup([[m]],0,0,byId,tol);
  if(members.length===1)return [single(members[0])];
  const sorted=[...members].sort((a,b)=>a.angle-b.angle||a.id-b.id);
  const gaps=sorted.map((m,i)=>mod(sorted[(i+1)%sorted.length].angle-m.angle));
  let pitch=Math.min(...gaps);
  if(!(pitch>atol))return sorted.map(single);
  const n=Math.round(TAU/pitch);
  if(n>=2&&Math.abs(TAU/n-pitch)<=atol)pitch=TAU/n;
  let start=0;
  if(gaps.some(g=>Math.abs(g-pitch)>atol)){
    // Equivalent gaps can differ by a few ulps between JavaScript engines.
    // Use the original block order to choose between equal starting sectors.
    const largest=Math.max(...gaps);
    let firstId=Infinity;
    for(let i=0;i<gaps.length;i++){
      const next=(i+1)%sorted.length;
      if(largest-gaps[i]<=atol && sorted[next].id<firstId){
        start=next;
        firstId=sorted[next].id;
      }
    }
  }
  const ordered=sorted.slice(start).concat(sorted.slice(0,start)),runs=[];
  for(const m of ordered){
    const run=runs.at(-1);
    if(run&&adist(m.angle,run[0].angle+run.length*pitch)<=atol)run.push(m);else runs.push([m]);
  }
  if(runs.length>1&&runs.every(r=>r.length===runs[0].length)){
    const az=TAU/runs.length;
    if(runs.every((r,i)=>adist(r[0].angle,runs[0][0].angle+i*az)<=atol)){
      const g=nativeGroup(runs,pitch,az,byId,tol);if(g)return [g];
    }
  }
  return runs.flatMap(r=>{const g=nativeGroup([r],pitch,0,byId,tol);return g?[g]:r.map(single);});
}
export function discoverPlanarSymmetry(model,graph,metadata,{selectedFaces,tol=1e-7}={}){
  if(!(Number.isFinite(tol)&&tol>0))throw Error('Invalid symmetry coordinate tolerance');
  const selected=new Set(selectedFaces??metadata.filter(f=>!['air','hole'].includes(f.kind)).map(f=>f.id)),meta=new Map(metadata.map(f=>[f.id,f]));
  const descriptions=graph.faces.filter(f=>selected.has(f.id)).map(f=>({id:f.id,area:f.area,meta:meta.get(f.id),
    outer:describeLoop(f.outer,model.points,tol),holes:f.holes.map(h=>describeLoop(h,model.points,tol))}));
  const byId=new Map(descriptions.map(f=>[f.id,f]));
  const radius=model.points.reduce((r,p)=>Math.max(r,Math.hypot(...p)),1),atol=tol/(radius*4);
  const self=descriptions.map(f=>{
    if(!anchorOf(f,tol))return {region:f.id,order:null,continuous:true,anglesDeg:[]};
    const a=rotations(f,f,tol,atol),n=a.length;
    const complete=n>0&&a.every((x,i)=>adist(x,i*TAU/n)<=atol);
    return {region:f.id,order:complete?n:1,continuous:false,anglesDeg:a.map(x=>x*DEG)};
  });
  const used=new Set(),groups=[];
  // Materials and target kind must agree; circuit identity/turns remain per-image.
  const key=f=>f.meta.kind+':'+(f.meta.material?.id??'')+':'+(f.meta.machineGroup??'');
  for(const f of descriptions){
    if(used.has(f.id))continue;used.add(f.id);const members=[{id:f.id,angle:0}];
    // Centered faces are handled by internal sector symmetry in the next stage.
    if(anchorOf(f,tol))for(const g of descriptions){
      if(used.has(g.id)||key(f)!==key(g)||Math.abs(f.area-g.area)>Math.max(tol*radius*8,1e-12*f.area))continue;
      const a=rotations(f,g,tol,atol);if(a.length===1){members.push({id:g.id,angle:a[0]});used.add(g.id);}
    }
    groups.push(...packOrbit(members,byId,tol,atol));
  }
  groups.sort((a,b)=>a.representative-b.representative);
  return {axis:'global X',center:[0,0],toleranceMm:tol,physicalRegions:descriptions.length,groups,self,
    repeatingGroups:groups.filter(g=>g.images.length>1).length,representativeRegions:groups.length,
    // These are region orbits, not the final KV count.
    independentRegions:descriptions.length};
}
