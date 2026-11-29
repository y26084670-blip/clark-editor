// Geometry-only foundation for planar CLARK import. All lengths are in mm.
// Edges are directed: {a,b} vertex indices and signed sweep (radians, 0 for line).
const TAU=2*Math.PI;
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const norm=a=>Math.hypot(...a);
const mod=(a,b)=>((a%b)+b)%b;
export function arcData(a,b,sweep) {
  const d=sub(b,a), l=norm(d);
  if (!(l>0) || !Number.isFinite(sweep) || Math.abs(sweep)>=TAU || sweep===0) throw Error('Invalid arc');
  const t=1/(2*Math.tan(sweep/2));
  const c=[(a[0]+b[0])/2-d[1]*t,(a[1]+b[1])/2+d[0]*t];
  const r=l/(2*Math.abs(Math.sin(sweep/2)));
  if (!c.every(Number.isFinite)||!Number.isFinite(r)) throw Error('Unrepresentable arc');
  return {c,r,start:Math.atan2(a[1]-c[1],a[0]-c[0]),sweep};
}
function onArc(angle,g) {return mod((angle-g.start)*Math.sign(g.sweep),TAU)<=Math.abs(g.sweep)+1e-12;}
export function edgeArea(a,b,sweep=0,origin=[0,0]) {
  let s=cross(sub(a,origin),sub(b,origin))/2;
  if(sweep) {
    const {r}=arcData(a,b,sweep);
    // Avoid cancellation for small angles.
    const x=sweep;
    const delta=Math.abs(x)<0.01? x**3*(1/6-x*x/120+x**4/5040):x-Math.sin(x);
    s+=r*r*delta/2;
  }
  return s;
}
// Endpoints of a circular subarc are retained. The apex lies on the angular
// bisector and the two straight segments add exactly the circular-segment area.
// In normalized coordinates each half is (cos(q), sin(q)) -> (cos(q)+w,0).
// The maximum radial distance is at an endpoint, the minimum at the clamped
// perpendicular projection. Every intermediate ray crosses both boundaries,
// hence the maximum radial error bounds their two-sided geometric distance.
export function equalAreaArcFacet(radius,sweep) {
  const s=Math.abs(sweep);
  if(!(Number.isFinite(radius)&&radius>0&&s>0&&s<Math.PI))throw Error('Invalid arc facet');
  const q=s/2,sn=Math.sin(q),cs=Math.cos(q);
  const ds=s<.01?s**3*(1/6-s*s/120+s**4/5040):s-Math.sin(s);
  const w=ds/(2*sn),h=cs+w,den=w*w+sn*sn;
  const t=den>0?Math.max(0,Math.min(1,(sn*sn-cs*w)/den)):0;
  const rmin=Math.hypot(cs+t*w,sn*(1-t)),rmax=Math.max(1,h);
  const offset=radius*w,bound=radius*Math.max(0,1-rmin,rmax-1)+64*Number.EPSILON*radius;
  if(!Number.isFinite(offset)||!Number.isFinite(bound))throw Error('Unrepresentable arc facet');
  return {offset,bound};
}
export function equalAreaCircle(radius,angle) {
  if(!(radius>0&&Number.isFinite(radius)&&angle>0&&angle<Math.PI)) throw Error('Invalid circular sector');
  const q=angle/2;
  const h=radius*Math.sqrt(q/Math.tan(q));
  return {h,vertexRadius:h/Math.cos(q),area:radius*radius*q,maxError:Math.max(radius-h,h/Math.cos(q)-radius)};
}
export function equalAreaAnnulus(ri,ro,angle) {
  if(!(ri>=0&&ro>ri&&Number.isFinite(ro)&&angle>0&&angle<Math.PI)) throw Error('Invalid annular sector');
  const q=angle/2, mid=(ri+ro)/2*q/Math.tan(q), half=(ro-ri)/2;
  const inner=mid-half,outer=mid+half;
  // Nonnegative inner offset is not guaranteed by the equations.
  if(!(inner>0)) throw Error('No positive inner offset; refine sector');
  return {inner,outer,thickness:outer-inner,area:(outer*outer-inner*inner)*Math.tan(q)};
}
export function polygonArea(points) {
  const o=points[0]; return points.reduce((s,p,i)=>s+cross(sub(p,o),sub(points[(i+1)%points.length],o)),0)/2;
}
// Convexity check for independent counterclockwise triangles/quadrilaterals.
// This is a geometric precheck, not the native CLARK Jacobian certificate.
export function convexSection(points,relativeTol=1e-12) {
  if(![3,4].includes(points.length)||!points.every(p=>p.length===2&&p.every(Number.isFinite))) return false;
  const scale=Math.max(...points.map((p,i)=>norm(sub(p,points[(i+1)%points.length]))));
  if(!(scale>0))return false;
  const tol=relativeTol*scale*scale;
  return points.every((p,i)=>cross(sub(points[(i+1)%points.length],p),sub(points[(i+2)%points.length],points[(i+1)%points.length]))>tol);
}
export function extrudeSection(points,length) {
  if(!convexSection(points)||!Number.isFinite(length)||!(length>0)) throw Error('Only convex CCW triangle/quadrilateral sections');
  const [a,b,c,d=c]=points;
  return [a,b,d,c].flatMap(p=>[[-length/2,...p],[length/2,...p]]);
}
export function subdivideSection(points,nu,nv) {
  if(!convexSection(points)||![nu,nv].every(n=>Number.isSafeInteger(n)&&n>=1)||nu*nv>1e6) throw Error('Invalid subdivisions');
  const [a,b,c,d=c]=points;
  const point=(u,v)=>{if(v===1&&c.every((x,k)=>x===d[k]))return [...c];return [0,1].map(k=>(1-v)*((1-u)*a[k]+u*b[k])+v*((1-u)*d[k]+u*c[k]));};
  const cells=[];
  for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
    const p=[point(i/nu,j/nv),point((i+1)/nu,j/nv),point((i+1)/nu,(j+1)/nv),point(i/nu,(j+1)/nv)];
    const q=p.filter((a,k)=>a.some((x,d)=>x!==p[(k+1)%4][d]));
    const center=[0,1].map(k=>p.reduce((sum,x)=>sum+x[k],0)/4);
    const valid=convexSection(q)&&q.every((a,k)=>cross(sub(q[(k+1)%q.length],a),sub(center,a))>0);
    cells.push({points:p,center,area:polygonArea(q),valid,minEdge:Math.min(...q.map((a,k)=>norm(sub(q[(k+1)%q.length],a))))});
  }
  return cells;
}
// Directed arc/line boundary classification with exact analytic arcs (within floating precision).
function edgeClass(p,a,b,sweep,tol) {
  const d=sub(b,a), l=norm(d), v=sub(p,a);
  if (!sweep) {
    const t=(v[0]*d[0]+v[1]*d[1])/(l*l);
    const boundary=t>=-tol/l&&t<=1+tol/l&&Math.abs(cross(d,v))/l<=tol;
    const hit=(a[1]>p[1])!==(b[1]>p[1])&&a[0]+(p[1]-a[1])*d[0]/d[1]>p[0];
    return {boundary,crossings:Number(hit)};
  }
  const g=arcData(a,b,sweep),delta=sub(p,g.c),rad=norm(delta);
  const boundary=norm(v)<=tol||norm(sub(p,b))<=tol||Math.abs(rad-g.r)<=tol&&onArc(Math.atan2(delta[1],delta[0]),g);
  // Split at vertical extrema; each piece has monotone Z. Use half-open crossing rule.
  const lo=Math.min(g.start,g.start+sweep),hi=Math.max(g.start,g.start+sweep);
  const cuts=[0,1];
  for(let k=Math.ceil((lo-Math.PI/2)/Math.PI);Math.PI/2+k*Math.PI<hi;k++){
    const t=(Math.PI/2+k*Math.PI-g.start)/sweep;if(t>1e-14&&t<1-1e-14)cuts.push(t);
  }
  cuts.sort((x,y)=>x-y);
  const evalP=t=>t===0?a:t===1?b:[g.c[0]+g.r*Math.cos(g.start+t*sweep),g.c[1]+g.r*Math.sin(g.start+t*sweep)];
  let crossings=0;
  for(let k=1;k<cuts.length;k++){
    let t0=cuts[k-1],t1=cuts[k],u=evalP(t0),w=evalP(t1);
    if((u[1]>p[1])===(w[1]>p[1]))continue;
    for(let i=0;i<48;i++){const m=(t0+t1)/2,z=evalP(m)[1];if((z>p[1])===(u[1]>p[1]))t0=m;else t1=m;}
    if(evalP((t0+t1)/2)[0]>p[0])crossings++;
  }
  return {boundary,crossings};
}
export function locate(p,loop,points,tol) {
  let n=0;
  for(const e of loop.edges){const c=edgeClass(p,points[e.a],points[e.b],e.sweep,tol);if(c.boundary)return -1;n+=c.crossings;}
  return n%2;
}
// Halfedge walks for an already noded nonintersecting planar graph.
// Open ends, duplicated tangent directions and zero-area walks are rejected.
// Crossing/tangency/intersection certification must precede production use.
export function reconstructFaces(model,{tol=1e-8}={}) {
  const {points,edges}=model;
  if(!Number.isFinite(tol)||tol<=0)throw Error('Invalid geometry tolerance');
  const outgoing=points.map(()=>[]),half=[];
  for(const [id,e] of edges.entries()){
    const a=points[e.a],b=points[e.b];if(!a||!b||norm(sub(a,b))<=tol)throw Error('Invalid edge '+id);
    for(const [start,end,sweep] of [[e.a,e.b,e.sweep||0],[e.b,e.a,-(e.sweep||0)]]){
      const p=points[start],q=points[end],dir=Math.atan2(q[1]-p[1],q[0]-p[0])-sweep/2;
      const i=half.length;half.push({a:start,b:end,sweep,id,dir:mod(dir,TAU)});outgoing[start].push(i);
    }
  }
  const next=[];
  for(const list of outgoing){if(!list.length)continue;if(list.length===1)throw Error('Open contour');list.sort((i,j)=>half[i].dir-half[j].dir||i-j);
    for(let k=0;k<list.length;k++){
      const j=list[k],prev=list[(k+list.length-1)%list.length];
      if(mod(half[j].dir-half[prev].dir,TAU)<1e-12)throw Error('Ambiguous tangent at vertex '+half[j].a);
      next[j^1]=prev;
    }
  }
  const seen=new Set(),loops=[];
  for(let start=0;start<half.length;start++){
    if(seen.has(start))continue;let i=start;const es=[];
    do{if(seen.has(i)||next[i]===undefined)throw Error('Invalid halfedge walk');seen.add(i);es.push(half[i]);i=next[i];}while(i!==start);
    const o=points[es[0].a];let area=0;
    for(const e of es)area+=edgeArea(points[e.a],points[e.b],e.sweep,o);
    if(Math.abs(area)<=tol*tol)throw Error('Zero-area face walk');
    loops.push({edges:es,area});
  }
  const faces=loops.filter(l=>l.area>0).map((outer,id)=>({id,outer,holes:[],area:outer.area}));
  const containing=p=>faces.filter(f=>locate(p,f.outer,points,tol)===1).sort((a,b)=>a.outer.area-b.outer.area);
  for(const hole of loops.filter(l=>l.area<0)){
    const e=hole.edges[0],a=points[e.a],b=points[e.b];
    const mid=e.sweep?(()=>{const g=arcData(a,b,e.sweep),s=g.start+e.sweep/2;return [g.c[0]+g.r*Math.cos(s),g.c[1]+g.r*Math.sin(s)];})():[(a[0]+b[0])/2,(a[1]+b[1])/2];
    const d=sub(b,a),l=norm(d);const p=[mid[0]-d[1]/l*tol*8,mid[1]+d[0]/l*tol*8];
    const parents=containing(p);
    if(parents.length){const f=parents[0];f.holes.push(hole);f.area+=hole.area;}
  }
  for(const f of faces)if(!(f.area>tol*tol))throw Error('Invalid bounded face area');
  function faceAt(p){
    if(loops.some(l=>locate(p,l,points,tol)===-1))throw Error('Point on boundary: '+p);
    const candidates=containing(p).filter(f=>!f.holes.some(h=>locate(p,h,points,tol)!==0));
    if(candidates.length!==1)throw Error('Point is outside or ambiguous in bounded faces: '+p);
    return candidates[0];
  }
  return {faces,faceAt};
}
