// Area-conservative shared boundary polygonization and 2D slab partition.
// This is an initial geometry-only implementation, not a proof of physical equivalence.
import earcut from 'three/src/extras/lib/earcut.js';
import {arcData, equalAreaArcFacet, polygonArea, reconstructFaces, convexSection} from './geometry.js';
import {refinedContourTriangles, transverseQuality} from './qualityPartition.js';
import {rotateSection} from './symmetry.js';
import {sectorArcCounts,sectorPhases,clipAnnularSector,splitSectorBands} from './sectorPartition.js';
import {machinePartitions} from './machinePartition.js';
import {structuredMachineRegion} from './structuredPartition.js';
import {annularQuads,contourAxes,facetAxes,localMirrorPatches,polygonIndex,reflection,splitTriangles,symmetricFacePartition} from './contourSymmetry.js';
const TAU=2*Math.PI;
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]], dot=(a,b)=>a[0]*b[0]+a[1]*b[1], cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const dist=(a,b)=>Math.hypot(...sub(a,b)), mix=(a,b,t)=>[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];
const mod=(a,b)=>((a%b)+b)%b;
function onArc(p,g,tol){return Math.abs(dist(p,g.c)-g.r)<=tol && (mod((Math.atan2(p[1]-g.c[1],p[0]-g.c[0])-g.start)*Math.sign(g.sweep),TAU)<=Math.abs(g.sweep)+tol/g.r || mod((g.start-Math.atan2(p[1]-g.c[1],p[0]-g.c[0]))*Math.sign(g.sweep),TAU)<=tol/g.r);}
function onLine(p,a,b,tol){const v=sub(b,a),w=sub(p,a),l=dist(a,b);return Math.abs(cross(v,w))/l<=tol&&dot(w,v)>=-tol*l&&dot(w,v)<=l*l+tol*l;}
function arcMid(g){return [g.c[0]+g.r*Math.cos(g.start+g.sweep/2),g.c[1]+g.r*Math.sin(g.start+g.sweep/2)];}
function bbox(a,b,g){if(!g)return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])]; const pts=[a,b];for(let k=0;k<4;k++){const p=[g.c[0]+g.r*Math.cos(k*Math.PI/2),g.c[1]+g.r*Math.sin(k*Math.PI/2)];if(onArc(p,g,1e-8))pts.push(p);}return [Math.min(...pts.map(p=>p[0])),Math.min(...pts.map(p=>p[1])),Math.max(...pts.map(p=>p[0])),Math.max(...pts.map(p=>p[1]))];}
function intersections(e,f,tol){
  const {a,b,g}=e,{a:c,b:d,g:h}=f;
  if(!g&&!h){const u=sub(b,a),v=sub(d,c),w=sub(c,a),det=cross(u,v),lu=dist(a,b),lv=dist(c,d);
    if(Math.abs(det)<=tol*Math.max(lu,lv)){
      if(Math.abs(cross(u,w))/lu>tol||Math.abs(cross(u,sub(d,a)))/lu>tol)return [];
      const p=dot(w,u)/lu**2,q=dot(sub(d,a),u)/lu**2,lo=Math.max(0,Math.min(p,q)),hi=Math.min(1,Math.max(p,q));
      if((hi-lo)*lu>tol)throw Error('Overlapping line boundaries');
      return hi>=lo-tol/lu?[mix(a,b,(hi+lo)/2)]:[];
    }
    const t=cross(w,v)/det,s=cross(w,u)/det;
    return t>=-tol/lu&&t<=1+tol/lu&&s>=-tol/lv&&s<=1+tol/lv?[mix(a,b,t)]:[];
  }
  if(!g&&h){const v=sub(b,a),w=sub(a,h.c),len=dist(a,b),u=v.map(x=>x/len),s=-dot(w,u),base=mix(a,b,s/len),rr=h.r**2-dist(base,h.c)**2;
    if(rr< -tol*(2*h.r+tol))return [];
    return [s-Math.sqrt(Math.max(0,rr)),s+Math.sqrt(Math.max(0,rr))].filter(t=>t>=-tol&&t<=len+tol).map(t=>mix(a,b,t/len)).filter(p=>onArc(p,h,tol*4));}
  if(g&&!h)return intersections(f,e,tol);
  const D=dist(g.c,h.c);
  if(D<=tol&&Math.abs(g.r-h.r)<=tol){
    const interior=(p,k,l,m)=>onArc(p,k,tol)&&dist(p,l)>tol&&dist(p,m)>tol;
    if(interior(a,h,c,d)||interior(b,h,c,d)||interior(c,g,a,b)||interior(d,g,a,b)||interior(arcMid(g),h,c,d)||interior(arcMid(h),g,a,b))throw Error('Overlapping arc boundaries');
    return [a,b].filter(p=>onArc(p,h,tol));
  }
  if(D<=tol||D>g.r+h.r+tol||D<Math.abs(g.r-h.r)-tol)return [];
  const x=(g.r*g.r-h.r*h.r+D*D)/(2*D),r2=g.r*g.r-x*x;
  if(r2< -tol*(2*g.r+tol))return [];
  const u=sub(h.c,g.c).map(x=>x/D),p=[g.c[0]+x*u[0],g.c[1]+x*u[1]],s=Math.sqrt(Math.max(0,r2));
  return [[p[0]-s*u[1],p[1]+s*u[0]],[p[0]+s*u[1],p[1]-s*u[0]]].filter(p=>onArc(p,g,tol*4)&&onArc(p,h,tol*4));
}
// Graph must be noded: contacts are permitted only at shared endpoint indices.
export function certifyGraph(model,tol=1e-8){
  const es=model.edges.map((e,id)=>{const a=model.points[e.a],b=model.points[e.b];if(!a||!b||dist(a,b)<=tol)throw Error('Collapsed boundary '+id);const g=e.sweep?arcData(a,b,e.sweep):null;return {...e,id,a,b,g,box:bbox(a,b,g)};});
  es.sort((a,b)=>a.box[0]-b.box[0]);
  for(let i=0;i<es.length;i++){const a=es[i];for(let j=i+1;j<es.length;j++){const b=es[j];if(b.box[0]>a.box[2]+tol)break;if(b.box[1]>a.box[3]+tol||b.box[3]<a.box[1]-tol)continue;
    const ea=model.edges[a.id],eb=model.edges[b.id],shared=[ea.a,ea.b].filter(k=>k===eb.a||k===eb.b).map(k=>model.points[k]);
    try{for(const p of intersections(a,b,tol))if(!shared.some(q=>dist(p,q)<=tol*8))throw Error('Non-noded intersection');}catch(e){throw Error(`Boundaries ${a.id+1}, ${b.id+1}: ${e.message}`);}
  }}
  return true;
}
// Split each circular arc into small arcs. Retain their endpoints; insert a point
// outside the chord so that the signed area of the two straight edges equals the arc.
// Shared edges are polygonized once, then traversed in either direction by incident faces.
export function polygonize(model,tolerance,{tol=1e-8,maxSegments=30000,arcCounts=new Map()}={}){
  if(!(tolerance>0&&Number.isFinite(tolerance)))throw Error('Positive geometry tolerance required');
  const points=model.points.map(p=>[...p]),edges=[],chains=[],maxErrors=[];
  for(const [id,e] of model.edges.entries()){
    const a=points[e.a],b=points[e.b];let ids=[e.a],error=0;
    if(e.sweep){const g=arcData(a,b,e.sweep);let n=arcCounts.get(id)??Math.max(1,Math.ceil(Math.abs(e.sweep)/(Math.PI/2)));
      const arcPart=angle=>equalAreaArcFacet(g.r,angle);
      // Search an admissible subdivision count rather than rounding every
      // independent arc to the next power of two. Explicit sector counts
      // remain aligned and are refined only by integer multiples of two.
      if(!arcCounts.has(id)){
        let lo=n-1,hi=n;
        while(arcPart(e.sweep/hi).bound>tolerance){
          lo=hi;hi=Math.min(maxSegments,hi*2);
          if(hi<=lo)throw Error('Geometry tolerance requires too many facets');
        }
        while(hi-lo>1){const mid=Math.floor((lo+hi)/2);
          if(arcPart(e.sweep/mid).bound<=tolerance)hi=mid;else lo=mid;}
        n=hi;
      }else while(arcPart(e.sweep/n).bound>tolerance){
        n*=2;if(n>maxSegments)throw Error('Geometry tolerance requires too many facets');
      }
      if(edges.length+2*n>maxSegments)throw Error('Boundary facet budget exceeded');
      const part=arcPart(e.sweep/n);error=part.bound;
      for(let j=0;j<n;j++){const t=(j+.5)/n,th=g.start+e.sweep*t,midRadius=g.r*Math.cos(e.sweep/(2*n))+part.offset;
        ids.push(points.length);points.push([g.c[0]+midRadius*Math.cos(th),g.c[1]+midRadius*Math.sin(th)]);
        if(j+1<n){const angle=g.start+e.sweep*(j+1)/n;ids.push(points.length);points.push([g.c[0]+g.r*Math.cos(angle),g.c[1]+g.r*Math.sin(angle)]);}
      }
    }
    ids.push(e.b);chains.push(ids);maxErrors.push(error);
    for(let i=1;i<ids.length;i++)edges.push({a:ids[i-1],b:ids[i],sweep:0,source:id});
  }
  const poly={points,edges};certifyGraph(poly,tol);
  return {...poly,chains,maxError:Math.max(0,...maxErrors)};
}
const lineY=(e,x)=>x===e.a[0]?e.a[1]:x===e.b[0]?e.b[1]:e.a[1]+(x-e.a[0])/(e.b[0]-e.a[0])*(e.b[1]-e.a[1]);
function cleanPolygon(ps,tol){const q=[];for(const p of ps)if(!q.length||dist(p,q.at(-1))>tol)q.push(p);if(q.length>1&&dist(q[0],q.at(-1))<=tol)q.pop();return q;}
function slabs(loops,tol,rotate){const tx=p=>rotate?[p[1],-p[0]]:p,back=p=>rotate?[-p[1],p[0]]:p;const rs=loops.map(l=>l.map(tx));
  if(rs.length===1){const p=rs[0].map(back);if(convexSection(p))return [p];}
  const values=rs.flat().map(p=>p[0]).sort((a,b)=>a-b),xs=[];
  for(const x of values)if(!xs.length||x-xs.at(-1)>tol)xs.push(x);
  const snap=x=>{let lo=0,hi=xs.length;while(lo<hi){const m=(lo+hi)>>1;if(xs[m]<x-tol)lo=m+1;else hi=m;}return xs[lo]??x;};
  const edges=rs.flatMap(l=>l.map((p,i)=>{const q=l[(i+1)%l.length];return {a:[snap(p[0]),p[1]],b:[snap(q[0]),q[1]]};})).filter(e=>e.a[0]!==e.b[0]);
  const out=[];for(let i=1;i<xs.length;i++){
    const x0=xs[i-1],x1=xs[i],xm=(x0+x1)/2;
    const active=edges.filter(e=>xm>Math.min(e.a[0],e.b[0])&&xm<Math.max(e.a[0],e.b[0])).sort((a,b)=>lineY(a,xm)-lineY(b,xm));
    if(active.length%2)throw Error('Odd scanline crossing count');
    for(let k=0;k<active.length;k+=2){const a=active[k],b=active[k+1],y0=lineY(a,x0),y1=lineY(a,x1),z0=lineY(b,x0),z1=lineY(b,x1);
      if(z0<y0-tol||z1<y1-tol||lineY(b,xm)-lineY(a,xm)<=tol)throw Error('Folded or thin scanline strip');
      const p=cleanPolygon([[x0,y0],[x1,y1],[x1,z1],[x0,z0]],tol).map(back);
      if(!convexSection(p))throw Error('Invalid trapezoid section');out.push(p);
    }
  }
  return out;
}
const minEdge=p=>Math.min(...p.map((q,i)=>dist(q,p[(i+1)%p.length])));
function hull(ps,tol){const p=[...ps].sort((a,b)=>a[0]-b[0]||a[1]-b[1]),lower=[],upper=[];for(const [list,arr] of [[lower,p],[upper,[...p].reverse()]])for(const x of arr){while(list.length>=2&&cross(sub(list.at(-1),list.at(-2)),sub(x,list.at(-1)))<=tol*dist(list.at(-1),list.at(-2)))list.pop();if(!list.length||dist(x,list.at(-1))>tol)list.push(x);}return lower.slice(0,-1).concat(upper.slice(0,-1));}
function mergeBlocks(blocks,tol,quality=0){let arr=blocks.slice();const key=p=>`${Math.round(p[0]/tol)},${Math.round(p[1]/tol)}`;for(let pass=0;pass<32;pass++){
  const map=new Map(),used=new Set(),merged=[];
  for(let i=0;i<arr.length;i++)for(let j=0;j<arr[i].length;j++){const a=arr[i][j],b=arr[i][(j+1)%arr[i].length],k=key(a)+'|'+key(b),r=key(b)+'|'+key(a),other=map.get(r);if(other!==undefined&&other!==i&&!used.has(i)&&!used.has(other)){
    const h=hull([...arr[i],...arr[other]],tol);const area=polygonArea(arr[i])+polygonArea(arr[other]);
    if(convexSection(h)&&transverseQuality(h)>=quality&&Math.abs(polygonArea(h)-area)<=Math.max(tol*tol,area*1e-11)){used.add(i);used.add(other);merged.push(h);}
  }map.set(k,i);}
  if(!used.size)break;arr=arr.filter((_,i)=>!used.has(i)).concat(merged);
}return arr;}
// Triangulate only the approximated analytic contours, not the input FEM mesh.
// A polar sweep is a second candidate for annular/rotational regions.
function radialSlabs(loops,tol) {
  const points=loops.flat();const angle=p=>mod(Math.atan2(p[1],p[0]),TAU);
  if(points.some(p=>Math.hypot(...p)<=tol))throw Error('Origin on radial boundary');
  const es=loops.flatMap(l=>l.map((p,i)=>({a:p,b:l[(i+1)%l.length]})));
  const values=[0,TAU,...points.map(angle)].sort((a,b)=>a-b),angles=[];
  for(const a of values)if(!angles.length||a-angles.at(-1)>1e-12)angles.push(a);
  if(TAU-angles.at(-1)>1e-12)angles.push(TAU);else angles[angles.length-1]=TAU;
  const ray=a=>[Math.cos(a),Math.sin(a)];
  function hit(e,d){const v=sub(e.b,e.a),den=cross(d,v);if(Math.abs(den)<=tol*1e-4)return null;
    const r=cross(e.a,v)/den,t=cross(e.a,d)/den;
    return {r,t};}
  const on=(e,a)=>{const d=ray(a),pa=e.a,pb=e.b;for(const p of [pa,pb])if(Math.abs(cross(d,p))<tol&&dot(d,p)>0)return p;const h=hit(e,d);if(!h||h.r<=0||h.t< -1e-7||h.t>1+1e-7)throw Error('Ambiguous radial endpoint');return d.map(x=>x*h.r);};
  const out=[];for(let i=1;i<angles.length;i++){
    const a=angles[i-1],b=angles[i],d=ray((a+b)/2),active=[];
    for(const e of es){const h=hit(e,d);if(h&&h.r>tol&&h.t>0&&h.t<1)active.push({e,r:h.r});}
    active.sort((x,y)=>x.r-y.r);if(active.length%2)throw Error('Origin inside radial face or odd crossing');
    for(let k=0;k<active.length;k+=2){const u=active[k].e,v=active[k+1].e;const p=cleanPolygon([on(u,a),on(v,a),on(v,b),on(u,b)],tol);if(!convexSection(p))throw Error('Invalid radial block');out.push(p);}
  }
  return mergeBlocks(out,tol);
}
function contourTriangles(loops,tol) {
  const points=loops.flat(),holes=[];let offset=loops[0].length;
  for(const h of loops.slice(1)){holes.push(offset);offset+=h.length;}
  const ix=earcut(points.flat(),holes,2),tri=[];
  for(let i=0;i<ix.length;i+=3){let p=ix.slice(i,i+3).map(k=>points[k]);if(polygonArea(p)<0)p=p.reverse();if(!convexSection(p))throw Error('Invalid contour triangle');tri.push(p);}
  return mergeBlocks(tri,tol);
}
function loopPoints(loop,poly,model){return loop.edges.flatMap(e=>{const ids=poly.chains[e.id];return (model.edges[e.id].a===e.a?ids:[...ids].reverse()).slice(0,-1).map(i=>poly.points[i]);});}
// Verify equality of directed boundary chains, including T junctions. For
// positive CCW convex blocks this tests coverage, not just total area:
// the sum of winding numbers must agree with the source polygonal region.
// This is a tolerance-based certificate for the polygonal approximation,
// not a certificate for the original analytic CAD curves.
export function certifyPartition(loops,blocks,tol=1e-8){
  const edges=[];
  for(const [polys,reverse] of [[blocks,false],[loops,true]])for(const p of polys)for(let i=0;i<p.length;i++){
    const [a,b]=reverse?[p[(i+1)%p.length],p[i]]:[p[i],p[(i+1)%p.length]],v=sub(b,a),len=dist(a,b);
    if(!(len>tol))throw Error('Collapsed partition boundary');
    edges.push({a,b,len,u:v.map(x=>x/len),box:bbox(a,b,null),events:[[0,1],[len,-1]]});
  }
  edges.sort((a,b)=>a.box[0]-b.box[0]);
  const add=(a,b,sign)=>{const u=dot(sub(b.a,a.a),a.u),v=dot(sub(b.b,a.a),a.u),lo=Math.max(0,Math.min(u,v)),hi=Math.min(a.len,Math.max(u,v));
    if(hi>lo){a.events.push([lo,sign],[hi,-sign]);}};
  for(let i=0;i<edges.length;i++){
    const a=edges[i];for(let j=i+1;j<edges.length;j++){
      const b=edges[j];if(b.box[0]>a.box[2]+tol)break;if(b.box[1]>a.box[3]+tol||b.box[3]<a.box[1]-tol)continue;
      if(Math.abs(cross(a.u,sub(b.a,a.a)))>tol||Math.abs(cross(a.u,sub(b.b,a.a)))>tol||Math.abs(cross(b.u,sub(a.a,b.a)))>tol||Math.abs(cross(b.u,sub(a.b,b.a)))>tol)continue;
      const sign=dot(a.u,b.u)>0?1:-1;add(a,b,sign);add(b,a,sign);
    }
  }
  for(const e of edges){e.events.sort((a,b)=>a[0]-b[0]);let mult=0,pos=0,residual=0;for(const [x,delta] of e.events){residual+=Math.abs(mult)*(x-pos);pos=x;mult+=delta;}
    if(residual>tol*8)throw Error('Partition boundary coverage mismatch');}
  return true;
}
// A purely geometric internal cut: if the outer and inner contours enclose
// the origin and have disjoint radial envelopes, a regular polygon between
// the envelopes is guaranteed to lie within the material. No rotational
// equivalence of the source regions is assumed. The trial parameters are
// bounded heuristics, not user tolerances or changes to physical boundaries.
export function annularBandCandidates(loops,minBlockEdge,tol=1e-8){
  if(loops.length!==2||loops[0].length+loops[1].length<100)return [];
  const [outer,inner]=loops;
  function containsOrigin(p){
    let inside=false;
    for(let i=0;i<p.length;i++){
      const a=p[i],b=p[(i+1)%p.length];
      if((a[1]>0)!==(b[1]>0)&&a[0]-a[1]*(b[0]-a[0])/(b[1]-a[1])>0)inside=!inside;
    }return inside;
  }
  if(!(polygonArea(outer)>0&&polygonArea(inner)<0&&containsOrigin(outer)&&containsOrigin(inner)))return [];
  const rlo=inner.reduce((r,p)=>Math.max(r,Math.hypot(...p)),0);
  const rhi=outer.reduce((r,a,i)=>{
    const d=sub(outer[(i+1)%outer.length],a),dd=dot(d,d);
    if(!(dd>tol*tol))return 0;
    const t=Math.max(0,Math.min(1,-dot(a,d)/dd));
    return Math.min(r,Math.hypot(a[0]+t*d[0],a[1]+t*d[1]));
  },Infinity);
  if(!(rhi-rlo>4*minBlockEdge))return [];
  const out=[];
  for(const [n,fraction] of [[16,.25],[24,.65]]){
    const r=rlo+(rhi-rlo)*fraction;
    if(r*Math.cos(Math.PI/n)<=rlo+minBlockEdge||r>=rhi-minBlockEdge)continue;
    const ring=Array.from({length:n},(_,i)=>[r*Math.cos(TAU*i/n),r*Math.sin(TAU*i/n)]);
    out.push({n,fraction,radius:r,parts:[[ring,inner],[outer,ring.slice().reverse()]]});
  }
  return out;
}
// Polygonization may change lengths and areas while the directed incidence
// graph, including hole ownership, must be identical to the analytic source.
function checkFaceTopology(model,source,poly,after) {
  function key(loop,edges,children) {
    const ids=new Set(loop.edges.map(e=>{
      const edge=edges[e.id], id=children?edge.source:e.id;
      return (edge.a===e.a?1:-1)*(id+1);
    }));
    return [...ids].sort((a,b)=>a-b).join(',');
  }
  const signature=(f,edges,children)=>key(f.outer,edges,children)+'|'+f.holes.map(h=>key(h,edges,children)).sort().join('|');
  const actual=new Map(after.faces.map(f=>[signature(f,poly.edges,true),f.id]));
  return new Map(source.faces.map(f=>{
    const id=actual.get(signature(f,model.edges,false));
    if(id===undefined) throw Error('После аппроксимации изменились контур или принадлежность отверстия.');
    return [f.id,id];
  }));
}

function partitionCore(model,{tolerance=0.1,tol=1e-8,selectedFaces,regionGroups=[],sectorGroups=[],maxBlocks=12000,minBlockEdge=1,minQuality=.05,controlled,machine,structured}={}){
  certifyGraph(model,tol);const source=reconstructFaces(model,{tol}),arcCounts=sectorArcCounts(model,source,sectorGroups,tolerance,tol);
  const poly=controlled?.poly??polygonize(model,tolerance,{tol,arcCounts});
  const mapping=new Map();for(const l of [...model.labels,...(model.holes??[]).map(h=>({...h,hole:true}))]){const face=source.faceAt(l.point);if(mapping.has(face.id))throw Error('Multiple region labels in one face');mapping.set(face.id,l);}
  if(model.format==='FEMM'&&mapping.size!==source.faces.length)throw Error('Every bounded FEMM face needs an explicit material or hole label');
  // Reconstruct from the shared polygonal graph and verify its topology against analytic faces.
  const after=reconstructFaces(poly,{tol});if(after.faces.length!==source.faces.length)throw Error('Boundary approximation changed number of faces');
  const equivalent=controlled?checkFaceTopology(model,source,poly,after):null;
  const regions=[];
  for(const f of source.faces){const label=mapping.get(f.id);if(label?.hole){
    if(equivalent&&after.faceAt(label.point).id!==equivalent.get(f.id))throw Error('Hole label changed face during approximation');
    continue;
  }
    const loops=[loopPoints(f.outer,poly,model),...f.holes.map(h=>loopPoints(h,poly,model))],area=loops.reduce((s,p)=>s+polygonArea(p),0);
    const error=area-f.area;
    const limit=controlled?f.area*(controlled.areaPercent+1e-8)/100:Math.max(1e-7,f.area*1e-9);
    if((!controlled||selectedFaces.includes(f.id))&&Math.abs(error)>limit)throw Error('Area not conserved in region '+(f.id+1));
    if(label){const p=after.faceAt(label.point);if((equivalent&&p.id!==equivalent.get(f.id))||Math.abs(p.area-area)>Math.max(1e-7,area*1e-9))throw Error('Material label changed face during approximation');}
    if(selectedFaces&&!selectedFaces.includes(f.id))continue;
    regions.push({id:f.id,label,area:f.area,polygonArea:area,error,loops});
  }
  function decompose(r,{maxRounds=20,maxTriangles=Math.min(6000,2*maxBlocks),bandTrial=false}={}){
    const {loops,polygonArea:area}=r,candidates=[];
    function candidate(method,build,detail){try{const blocks=build(),a=blocks.reduce((s,p)=>s+polygonArea(p),0);
      if(blocks.length&&blocks.every(p=>convexSection(p))&&Math.abs(a-area)<=Math.max(1e-7,area*1e-9)){
        const min=Math.min(...blocks.map(minEdge)),q=Math.min(...blocks.map(transverseQuality));
        const bad=blocks.filter(p=>minEdge(p)<minBlockEdge*(1-1e-9)||transverseQuality(p)<minQuality).length;
        candidates.push({blocks,min,q,bad,method,detail});
      }
    }catch{}}
    candidate('radial',()=>radialSlabs(loops,tol));
    candidate('contour',()=>contourTriangles(loops,tol));
    if(!bandTrial)for(const rot of [false,true])candidate(rot?'slabs-z':'slabs-y',()=>mergeBlocks(slabs(loops,tol,rot),tol));
    if(bandTrial||!candidates.some(c=>!c.bad))candidate('refined',()=>mergeBlocks(refinedContourTriangles(loops,{minEdge:minBlockEdge,quality:minQuality*1.1,maxTriangles,maxRounds,tol}),tol,minQuality));
    if(!bandTrial)for(const cut of annularBandCandidates(loops,minBlockEdge,tol)){
      candidate('annular-bands',()=>cut.parts.flatMap(ls=>{
        const q={id:r.id,loops:ls,polygonArea:ls.reduce((a,p)=>a+polygonArea(p),0)};
        decompose(q,{maxRounds,maxTriangles,bandTrial:true});return q.blocks;
      }),{n:cut.n,fraction:cut.fraction,radius:cut.radius});
    }
    if(!candidates.length)throw Error('Cannot decompose region '+(r.id+1)+' without invalid sections');
    // Never prefer a smaller but invalid geometry over an admissible one.
    candidates.sort((a,b)=>a.bad-b.bad||a.blocks.length-b.blocks.length||b.q-a.q||b.min-a.min);
    let accepted;
    for(const c of candidates)try{certifyPartition(loops,c.blocks,tol);accepted=c;break;}catch{}
    if(!accepted)throw Error('Cannot certify partition coverage in region '+(r.id+1));
    r.blocks=accepted.blocks;r.minEdge=accepted.min;r.method=accepted.method;if(accepted.detail)r.methodDetail=accepted.detail;
  }
  // Polygonize all shared boundaries once. Only reuse a partition if every
  // rotated copy certifies against its actual polygonal region. An analytic
  // symmetry alone does not authorize shifting a separately faceted interface.
  const byId=new Map(regions.map(r=>[r.id,r])),acceptedGroups=[],rejectedGroups=[],covered=new Set();
  for(const g of regionGroups){
    if(g.images.length<2)continue;
    const r=byId.get(g.representative);
    if(!r||g.images.some(i=>!byId.has(i.region)||covered.has(i.region)))continue;
    if(!r.blocks)decompose(r);
    const copies=[];
    try{
      for(const i of g.images){
        const dst=byId.get(i.region),blocks=i.region===r.id?r.blocks:r.blocks.map(b=>b.map(v=>rotateSection(v,i.angle)));
        if(blocks.some(b=>!convexSection(b)||minEdge(b)<minBlockEdge*(1-1e-9)||transverseQuality(b)<minQuality))throw Error('Rotated block fails quality');
        certifyPartition(dst.loops,blocks,tol);
        const area=blocks.reduce((a,b)=>a+polygonArea(b),0);
        if(Math.abs(area-dst.polygonArea)>Math.max(1e-7,dst.polygonArea*1e-9))throw Error('Rotated area mismatch');
        copies.push({dst,blocks,min:blocks.reduce((a,b)=>Math.min(a,minEdge(b)),Infinity)});
      }
      for(const {dst,blocks,min} of copies){dst.blocks=blocks;dst.minEdge=min;covered.add(dst.id);}
      acceptedGroups.push(g);
    }catch(e){rejectedGroups.push({representative:g.representative,reason:e.message});}
  }
  const acceptedSectors=[],rejectedSectors=[];
  for(const spec of sectorGroups){
    const r=byId.get(spec.region),order=spec.order;
    if(!r||r.blocks||!Number.isSafeInteger(order)||order<3)continue;
    const pitch=TAU/order,candidates=[],reasons=[];
    for(const phase of sectorPhases(r.loops,order,tol)){
      let wedge;
      try{
        wedge=clipAnnularSector(r.loops,phase,order,tol);
        if(Math.abs(order*polygonArea(wedge)-r.polygonArea)>Math.max(1e-7,r.polygonArea*1e-9))throw Error('Representative sector area mismatch');
      }catch(e){reasons.push(e.message);continue;}
      // These bounded trials are internal geometric cuts only; source contours
      // and the user-selected approximation tolerance are unchanged.
      for(const fractions of [[.06,.08],[.1,.12],[.15,.2],[.03,.04],[.2,.25],[.05,.25],[.25,.05]])try{
        const bands=splitSectorBands(r.loops,wedge,phase,order,fractions,tol);
        const parts=bands.parts.map(loop=>{const q={id:r.id,loops:[loop],polygonArea:polygonArea(loop)};
          decompose(q,{maxRounds:30,maxTriangles:Math.min(3000,2*maxBlocks)});return q.blocks;});
        const local=parts.flat();
        if(local.some(b=>minEdge(b)<minBlockEdge*(1-1e-9)||transverseQuality(b)<minQuality))throw Error('Sector band block quality');
        if(local.length*order>maxBlocks)throw Error('Sector exceeds physical block budget');
        certifyPartition([bands.local],local,tol);
        const blocks=local.map(b=>b.map(v=>rotateSection(v,bands.mid)));
        candidates.push({phase,blocks,bandBlocks:parts.map(p=>p.length),cutOffsets:bands.cutOffsets,
          min:local.reduce((v,b)=>Math.min(v,minEdge(b)),Infinity),quality:local.reduce((v,b)=>Math.min(v,transverseQuality(b)),Infinity)});
      }catch(e){reasons.push(e.message);}
    }
    candidates.sort((a,b)=>a.blocks.length-b.blocks.length||b.quality-a.quality||b.min-a.min||a.phase-b.phase);
    for(const c of candidates)try{
      const sym={ls:order,yl:360/order,as:1,ya:0,kya:0};
      const images=Array.from({length:order},(_,i)=>({region:r.id,local:i+1,azimuth:1,angle:i*pitch,angleDeg:i*360/order}));
      const blocks=c.blocks.flatMap(b=>images.map(i=>i.angle?b.map(v=>rotateSection(v,i.angle)):b));
      if(blocks.some(b=>!convexSection(b)||minEdge(b)<minBlockEdge*(1-1e-9)||transverseQuality(b)<minQuality))throw Error('Expanded sector block quality');
      certifyPartition(r.loops,blocks,tol);
      const area=blocks.reduce((a,b)=>a+polygonArea(b),0);
      if(Math.abs(area-r.polygonArea)>Math.max(1e-7,r.polygonArea*1e-9))throw Error('Expanded sector area mismatch');
      r.blocks=blocks;r.minEdge=blocks.reduce((a,b)=>Math.min(a,minEdge(b)),Infinity);
      r.sectorOrbit={representative:r.id,representativeBlocks:c.blocks,images,sym,phaseDeg:c.phase*180/Math.PI,order};
      acceptedSectors.push({region:r.id,order,phaseDeg:r.sectorOrbit.phaseDeg,KV:c.blocks.length,images:blocks.length,sym,bandBlocks:c.bandBlocks,cutOffsets:c.cutOffsets});break;
    }catch(e){reasons.push(e.message);}
    if(!r.sectorOrbit)rejectedSectors.push({region:r.id,order,reasons:[...new Set(reasons)]});
  }
  let total=0;
  for(const r of regions){
    if(structured){
      const axes=contourAxes(model,source.faces[r.id]),side=machine?.sides.find(s=>s.region===r.id+1);
      if(axes.circular){
        const discrete=facetAxes(r.loops);
        axes.angles=discrete.angles;
      }
      r.contourAxes=axes;
      if(side?.slots.length>=3 && r.loops.length===2){
        const settings={minEdge:minBlockEdge,minQuality,tol,tolerance,target:structured.targetEdge,
          transitionTarget:structured.transitionTarget,marginFactor:structured.marginFactor,guideInner:structured.guideInner,budget:maxBlocks-total,certify:certifyPartition};
        let result,normalRows=false;const failed=[];
        for(const aligned of structured.normalRows?[true,false]:[false]){
          for(const radialRows of [1,2,4,8]){
            try{result=structuredMachineRegion(r,side,{...settings,normalRows:aligned,radialRows});normalRows=aligned;break;}
            catch(e){failed.push(e.message);}
          }
          if(result)break;
        }
        if(!result)throw Error([...new Set(failed)].join(' '));
        r.blocks=result.blocks;r.method='structured-machine';r.methodDetail={...result.detail,center:side.center,normalRows};
      }else if(axes.circular && r.loops.length===2){
        r.blocks=annularQuads(r.loops,axes.center,tol);certifyPartition(r.loops,r.blocks,tol);
        r.method='structured-annulus';
      }else{
        if(!axes.angles.length){
          const local=localMirrorPatches(r,model,source.faces[r.id],decompose,certifyPartition,tol,minBlockEdge,minQuality,transverseQuality);
          if(local){r.blocks=local.blocks;r.method='local-mirror-contour';r.methodDetail={patches:local.patches};}
        }
        if(!r.blocks)decompose(r);
        const index=polygonIndex(r.blocks);
        const symmetric=axes.angles.every(a=>{const f=reflection(axes.center,a);return r.blocks.every(p=>index(p.map(f)));});
        if(!symmetric){
          r.blocks=symmetricFacePartition(r,axes,decompose,certifyPartition,tol,minBlockEdge,minQuality,transverseQuality);
          r.method='mirror-contour';
        }
        if(axes.angles.length && r.blocks.some(b=>b.length===3)){
          r.blocks=splitTriangles(r.blocks,minBlockEdge,minQuality,transverseQuality);
          certifyPartition(r.loops,r.blocks,tol);
        }
      }
    }
    if(!r.blocks)decompose(r);
    total+=r.blocks.length;
    if(total>maxBlocks)throw Error('Large-block budget exceeded; change geometric tolerance or decomposition');
  }
  const alternatives = [];
  for(const side of structured?[]:(machine?.sides??[])) {
    const region=byId.get(side.region-1);
    const trial=machinePartitions(region,side,machine.type,decompose,certifyPartition,minBlockEdge,minQuality,transverseQuality,maxBlocks-total+region.blocks.length,tol);
    alternatives.push({region:region.id,...trial});
  }
  return {regions,totalBlocks:total,maxBoundaryError:poly.maxError,sourceFaces:source.faces.length,acceptedGroups,rejectedGroups,acceptedSectors,rejectedSectors,alignedCircleArcs:arcCounts.size,...(machine?{alternatives,maxBlocks}:{})};
}

// Rebuild with the old faceting if an aligned sector cannot be certified.
// A failed trial must not silently change the non-sector model.
export function partitionModel(model,options={}){
  let active=(options.sectorGroups??[]).filter(s=>Number.isSafeInteger(s.order)&&s.order>=3),rejected=[];
  while(active.length){
    let result;
    try{result=partitionCore(model,{...options,sectorGroups:active});}
    catch(e){rejected.push(...active.map(s=>({region:s.region,order:s.order,reasons:[e.message]})));break;}
    const accepted=new Set(result.acceptedSectors.map(s=>s.region));
    const failed=active.filter(s=>!accepted.has(s.region));
    if(!failed.length)return {...result,rejectedSectors:rejected};
    rejected.push(...failed.map(s=>result.rejectedSectors.find(r=>r.region===s.region)??{region:s.region,order:s.order,reasons:['No applicable annular sector']}));
    active=active.filter(s=>accepted.has(s.region));
  }
  const result=partitionCore(model,{...options,sectorGroups:[]});
  return {...result,rejectedSectors:rejected};
}
