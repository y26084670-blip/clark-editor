// Regular narrow annular sectors, built only after analytic rotational
// symmetry has been identified. No equality of unknown fields is implied.
import {arcData,equalAreaArcFacet,polygonArea} from './geometry.js';
import {rotateSection} from './symmetry.js';
const TAU=2*Math.PI;
const mod=(a,b)=>((a%b)+b)%b;
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const dist=(a,b)=>Math.hypot(...sub(a,b));
const ray=a=>[Math.cos(a),Math.sin(a)];
const mix=(a,b,t)=>[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];
const gcd=(a,b)=>b?gcd(b,a%b):a;
const lcm=(a,b)=>a/gcd(a,b)*b;
const arcBound=(r,s)=>equalAreaArcFacet(r,s).bound;
// Keep the endpoints of analytic full-circle arcs; align the new facets with
// every incident rotational region. If a bounded compatible grid cannot be
// found, the subsequent whole-region coverage certificate will reject reuse.
export function sectorArcCounts(model,graph,orders,tolerance,tol=1e-8,maxParts=12000){
 const circles=new Map(),byId=new Map(graph.faces.map(f=>[f.id,f]));
 for(const {region,order} of orders){
  if(!Number.isSafeInteger(order)||order<3)continue;
  const f=byId.get(region);if(!f)continue;
  for(const loop of [f.outer,...f.holes]){
   const es=loop.edges;if(!es.length||es.some(e=>!e.sweep))continue;
   const gs=es.map(e=>arcData(model.points[e.a],model.points[e.b],e.sweep)),r=gs[0].r;
   if(gs.some(g=>Math.hypot(...g.c)>tol||Math.abs(g.r-r)>tol||Math.sign(g.sweep)!==Math.sign(gs[0].sweep)))continue;
   if(Math.abs(Math.abs(es.reduce((s,e)=>s+e.sweep,0))-TAU)*r>tol*4)continue;
   const key=es.map(e=>e.id).sort((a,b)=>a-b).join(','),c=circles.get(key)??{es,r,order:1};
   c.order=lcm(c.order,order);circles.set(key,c);
  }
 }
 const counts=new Map();
 for(const c of circles.values()){
  if(!Number.isSafeInteger(c.order)||c.order>maxParts)continue;
  for(let n=c.order;n<=maxParts;n+=c.order){
   const ns=c.es.map(e=>Math.round(n*Math.abs(e.sweep)/TAU));
   if(ns.some((k,i)=>k<1||Math.abs(k*TAU/n-Math.abs(c.es[i].sweep))*c.r>tol*4||Math.abs(c.es[i].sweep)/k>Math.PI/2+1e-12||arcBound(c.r,Math.abs(c.es[i].sweep)/k)>tolerance))continue;
   c.es.forEach((e,i)=>counts.set(e.id,ns[i]));break;
  }
 }
 return counts;
}
export function sectorPhases(loops,order,tol=1e-8){
 const pitch=TAU/order,points=loops.flat(),rmax=points.reduce((r,p)=>Math.max(r,Math.hypot(...p)),1),atol=Math.max(tol/rmax,1e-10);
 const a=points.map(p=>mod(Math.atan2(p[1],p[0]),pitch)).sort((a,b)=>a-b),unique=[];
 for(const x of a)if(!unique.length||x-unique.at(-1)>atol)unique.push(x);
 if(unique.length>1&&unique[0]+pitch-unique.at(-1)<=atol)unique.pop();
 const gaps=unique.map((x,i)=>({gap:(i+1<unique.length?unique[i+1]:unique[0]+pitch)-x,phase:mod((x+(i+1<unique.length?unique[i+1]:unique[0]+pitch))/2,pitch)}));
 gaps.sort((a,b)=>b.gap-a.gap||a.phase-b.phase);
 return gaps.slice(0,8).map(x=>x.phase);
}
function radialHits(loops,d,tol){
 const out=[];
 for(const loop of loops)for(let i=0;i<loop.length;i++){
  const a=loop[i],b=loop[(i+1)%loop.length],u=cross(d,a),v=cross(d,b);
  if(Math.hypot(...a)<=tol||Math.abs(u)<=tol&&dot(d,a)>0)throw Error('Sector cut through a boundary vertex');
  if((u>0)===(v>0))continue;
  const p=mix(a,b,u/(u-v)),r=dot(d,p);
  if(r>tol)out.push(r);
 }
 out.sort((a,b)=>a-b);
 if(!out.length||out.length%2||out.some((x,i)=>i>0&&x-out[i-1]<=tol*4))throw Error('Sector cut is not annular or has an ambiguous intersection');
 return out.map(r=>d.map(x=>r*x));
}
// Clipping an oriented contour graph by a convex angular wedge of < pi.
// Only a single simply connected representative sector is accepted here.
export function clipAnnularSector(loops,phase,order,tol=1e-8){
 if(!Number.isSafeInteger(order)||order<3)throw Error('Invalid narrow sector order');
 const pitch=TAU/order,d0=ray(phase),d1=ray(phase+pitch),edges=[];
 const hit0=radialHits(loops,d0,tol),hit1=radialHits(loops,d1,tol);
 const planes=[p=>cross(d0,p),p=>cross(p,d1)];
 for(const loop of loops)for(let i=0;i<loop.length;i++){
  const a=loop[i],b=loop[(i+1)%loop.length];let lo=0,hi=1;
  for(const f of planes){
   const u=f(a),v=f(b);
   if(u<0&&v<0){lo=1;hi=0;break;}
   if(u<0)lo=Math.max(lo,u/(u-v));else if(v<0)hi=Math.min(hi,u/(u-v));
  }
  if(hi>lo){const p=mix(a,b,lo),q=mix(a,b,hi);if(dist(p,q)>tol)edges.push([p,q]);}
 }
 for(let i=0;i<hit0.length;i+=2)edges.push([hit0[i],hit0[i+1]]);
 for(let i=0;i<hit1.length;i+=2)edges.push([hit1[i+1],hit1[i]]);
 const points=[],next=new Map(),prev=new Set();
 const id=p=>{let k=points.findIndex(q=>dist(p,q)<=tol*4);if(k<0){k=points.length;points.push(p);}return k;};
 for(const [a,b] of edges){const i=id(a),j=id(b);if(i===j||next.has(i)||prev.has(j))throw Error('Ambiguous oriented sector boundary');next.set(i,j);prev.add(j);}
 if(points.length<3||next.size!==points.length||prev.size!==points.length)throw Error('Open sector boundary');
 const seen=new Set(),out=[];let k=0;
 do{if(seen.has(k)||!next.has(k))throw Error('Invalid sector loop');seen.add(k);out.push(points[k]);k=next.get(k);}while(k!==0);
 if(seen.size!==points.length||!(polygonArea(out)>tol*tol))throw Error('Sector intersection is not a single positive region');
 return out;
}
function clean(p,tol){
 let a=[];for(const x of p)if(!a.length||dist(x,a.at(-1))>tol)a.push(x);
 if(a.length>1&&dist(a[0],a.at(-1))<=tol)a.pop();
 for(let i=0;i<a.length&&a.length>3;){const b=a[(i+a.length-1)%a.length],c=a[i],d=a[(i+1)%a.length];
  if(Math.abs(cross(sub(c,b),sub(d,c)))<tol*(dist(b,c)+dist(c,d))&&dot(sub(c,b),sub(d,c))>=0){a.splice(i,1);i=0;}else i++;}
 return a;
}
function clip(p,limit,positive,tol){
 const out=[];for(let i=0;i<p.length;i++){const a=p[i],b=p[(i+1)%p.length],u=(a[0]-limit)*(positive?1:-1),v=(b[0]-limit)*(positive?1:-1);
  if(u>=0)out.push(a);if((u>=0)!==(v>=0))out.push(mix(a,b,u/(u-v)));}
 return clean(out,tol);
}
function segmentRadius(a,b){const d=sub(b,a),t=Math.max(0,Math.min(1,-dot(a,d)/dot(d,d)));return Math.hypot(...mix(a,b,t));}
// A complete annular band between the inner feature envelope and the outer
// boundary permits two straight internal chords in each narrow sector.
// The three parts avoid dragging short tooth/facet edges across the yoke.
// Cuts are artificial within one material, not shifted material interfaces.
export function splitSectorBands(loops,wedge,phase,order,fractions,tol=1e-8){
 if(loops.length<2)throw Error('Sector has no inner contour');
 const pitch=TAU/order,mid=phase+pitch/2,local=wedge.map(p=>rotateSection(p,-mid));
 const ri=loops.slice(1).flat().reduce((r,p)=>Math.max(r,Math.hypot(...p)),0),
   ro=loops[0].reduce((r,p,i)=>Math.min(r,segmentRadius(p,loops[0][(i+1)%loops[0].length])),Infinity);
 const gap=ro*Math.cos(pitch/2)-ri;
 if(!(gap>tol*16))throw Error('No complete annular band for yoke cuts');
 const [fi,fo]=fractions;if(!(fi>0&&fo>0&&fi+fo<1))throw Error('Invalid trial band offsets');
 const u1=ri+fi*gap,u2=ro*Math.cos(pitch/2)-fo*gap;
 const parts=[clip(local,u1,false,tol),clip(clip(local,u1,true,tol),u2,false,tol),clip(local,u2,true,tol)];
 if(parts.some(p=>p.length<3||!(polygonArea(p)>tol*tol)))throw Error('Invalid sector band');
 const total=parts.reduce((s,p)=>s+polygonArea(p),0),area=polygonArea(local);
 if(Math.abs(total-area)>Math.max(1e-7,area*1e-9))throw Error('Sector band area mismatch');
 return {local,parts,mid,cutOffsets:[u1,u2]};
}

// Split a CCW loop at actual radial intersections. Unlike a periodic sector,
// the cuts may be unequally spaced and may pass exactly through a vertex.
export function angularPaths(loop, angles, tol=1e-8) {
 const ccw=polygonArea(loop)>0?loop:[...loop].reverse(), n=ccw.length;
 const cuts=angles.map(theta=>{
   const d=ray(theta), hits=[];
   for(let i=0;i<n;i++){
     const a=ccw[i], b=ccw[(i+1)%n], u=cross(d,a), v=cross(d,b);
     if(Math.abs(u)<=tol && dot(d,a)>tol) {
       if(Math.abs(v)<=tol && dot(d,b)>tol) throw Error('Граница участка совпадает с радиальным ребром.');
       hits.push({pos:i,point:a});
     }
     if((u>tol&&v< -tol)||(u< -tol&&v>tol)) {
       const t=u/(u-v), p=mix(a,b,t);
       if(dot(d,p)>tol) hits.push({pos:i+t,point:p});
     }
   }
   if(hits.length!==1)throw Error('Радиальный разрез имеет несколько пересечений с контуром или не пересекает его.');
   return hits[0];
 });
 let turns=0;
 const paths=cuts.map((a,i)=>{
   const b=cuts[(i+1)%cuts.length], end=b.pos+(b.pos<=a.pos?n:0), points=[a.point];
   turns+=end-a.pos;
   for(let j=Math.floor(a.pos)+1;j<end;j++)points.push(ccw[j%n]);
   points.push(b.point);
   return points;
 });
 if(Math.abs(turns-n)>1e-6)throw Error('Радиальные разрезы обходят контур неоднозначно.');
 return paths;
}
