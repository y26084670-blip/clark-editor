// Coarse constrained triangulation of the analytic polygonal contours, with
// local quality refinement. No input FEM mesh is used. Boundary bisection
// preserves the exact polygonal interface (including partial-edge contacts).
import earcut from 'three/src/extras/lib/earcut.js';
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]],cross=(a,b)=>a[0]*b[1]-a[1]*b[0],distance=(a,b)=>Math.hypot(...sub(a,b));
const orient=(a,b,c)=>cross(sub(b,a),sub(c,a));
const k=(a,b)=>a<b?`${a}:${b}`:`${b}:${a}`;
export const transverseQuality=p=>{
  const a=p[0];let s=0,P=0;
  for(let i=0;i<p.length;i++){const b=p[i],c=p[(i+1)%p.length];s+=cross(sub(b,a),sub(c,a));P+=distance(b,c);}
  return 2*Math.sqrt(3)*Math.abs(s)/(P*P);
};
// Earcut is a starting triangulation, not the final block partition. Flip
// unconstrained diagonals in convex pairs to approach constrained Delaunay.
export function refinedContourTriangles(loops,{minEdge=1,quality=.08,maxTriangles=16000,tol=1e-8,maxRounds=30}={}){
  const points=loops.flat().map(p=>[...p]),holes=[];let offset=loops[0].length;
  for(const l of loops.slice(1)){holes.push(offset);offset+=l.length;}
  const ix=earcut(points.flat(),holes,2);let ts=[];
  function tri(a,b,c){const s=orient(points[a],points[b],points[c]);if(s<=tol*tol&&s>=-tol*tol)throw Error('Degenerate refined triangle');return s>0?[a,b,c]:[b,a,c];}
  if(ix.length/3>maxTriangles)throw Error('Coarse triangle budget exceeded');
  for(let i=0;i<ix.length;i+=3)ts.push(tri(...ix.slice(i,i+3)));
  function edgeMap(){const map=new Map();for(let i=0;i<ts.length;i++){const t=ts[i];for(let j=0;j<3;j++){const a=t[j],b=t[(j+1)%3],key=k(a,b),v={i,a,b,c:t[(j+2)%3]};if(!map.has(key))map.set(key,[]);map.get(key).push(v);}}return map;}
  const q=t=>transverseQuality(t.map(i=>points[i]));
  function improve(){
    // Batch disjoint in-circle flips of convex pairs. A scale-aware
    // positive threshold avoids near-cocircular oscillations.
    for(let pass=0;pass<150;pass++){
      const map=edgeMap(),used=new Set();let n=0;
      for(const es of map.values()){
        if(es.length!==2)continue;const [u,v]=es;
        if(used.has(u.i)||used.has(v.i)||u.a!==v.b||u.b!==v.a||u.c===v.c)continue;
        const a=points[u.a],b=points[u.b],c=points[u.c],d=points[v.c];
        const o1=orient(c,d,a),o2=orient(c,d,b),scale=Math.max(distance(c,d),distance(a,b),distance(a,c),distance(b,d));
        if(o1*o2>=0||Math.min(Math.abs(o1),Math.abs(o2))<1e-12*scale*scale||distance(c,d)<minEdge*(1-1e-9))continue;
        if(map.has(k(u.c,v.c)))continue;
        const ad=sub(a,d),bd=sub(b,d),cd=sub(c,d);
        const sq=x=>x[0]*x[0]+x[1]*x[1];
        const inc=sq(ad)*cross(bd,cd)-sq(bd)*cross(ad,cd)+sq(cd)*cross(ad,bd);
        if(inc<=1e-12*scale**4)continue;
        const nt1=tri(u.c,v.c,u.a),nt2=tri(v.c,u.c,u.b);
        ts[u.i]=nt1;ts[v.i]=nt2;used.add(u.i);used.add(v.i);n++;
      }
      if(!n)break;
    }
  }
  improve();
  // Off-centre Steiner points at the scale of problematic short edges. A
  // point may lie in another triangle of the same region; locate it before
  // insertion. This avoids stretching narrow teeth over a whole yoke.
  for(let pass=0;pass<maxRounds;pass++){
    const bad=ts.map((t,i)=>({t,q:q(t)})).filter(t=>t.q<quality).sort((a,b)=>a.q-b.q);
    if(!bad.length)break;
    let n=0;
    const pending=[];
    const clear=(p,r)=>points.every(x=>distance(p,x)>=r);
    for(const {t} of bad){
      const edges=t.map((a,j)=>({a,b:t[(j+1)%3],c:t[(j+2)%3],len:distance(points[a],points[t[(j+1)%3]])})).sort((a,b)=>a.len-b.len);
      const e=edges[0],a=points[e.a],b=points[e.b],c=points[e.c],d=sub(b,a),center=a.map((x,j)=>(x+b[j])/2),normal=[-d[1]/e.len,d[0]/e.len];
      const candidates=[1.5,1,2.5,.75,.5,4].map(f=>center.map((x,j)=>x+f*e.len*normal[j]));
      // Circumcentre as an additional possible support point.
      const u=sub(b,a),v=sub(c,a),uu=u[0]**2+u[1]**2,vv=v[0]**2+v[1]**2,den=2*cross(u,v);
      candidates.push([a[0]+(uu*v[1]-vv*u[1])/den,a[1]+(u[0]*vv-v[0]*uu)/den]);
      let chosen=null;
      for(const p of candidates){
        if(!p.every(Number.isFinite)||!clear(p,Math.max(minEdge*(1-1e-9),.48*e.len))||pending.some(x=>distance(x,p)<Math.max(minEdge,.5*e.len)))continue;
        let idx=-1;
        for(let i=0;i<ts.length;i++){
          const T=ts[i].map(k=>points[k]);
          if(T.every((v,j)=>orient(v,T[(j+1)%3],p)>1e-10*distance(v,T[(j+1)%3])**2)){idx=i;break;}
        }
        if(idx<0)continue;chosen=p;break;
      }
      if(chosen)pending.push(chosen);
      if(ts.length+2*pending.length>=maxTriangles-2)break;
    }
    for(const p of pending){
      const i=ts.findIndex(t=>t.every((v,j)=>orient(points[v],points[t[(j+1)%3]],p)>1e-10*distance(points[v],points[t[(j+1)%3]])**2));
      if(i<0)continue;const t=ts[i],mid=points.length;points.push(p);ts[i]=tri(t[0],t[1],mid);ts.push(tri(t[1],t[2],mid),tri(t[2],t[0],mid));n++;
    }
    // When the short-edge off-centre would fall outside the region, a
    // long constrained edge may be the obstacle. Add only collinear points,
    // with an edge-length floor; the physical boundary remains unchanged.
    const incidence=edgeMap(),taken=new Set(),splits=[];
    for(const t of ts){
      if(q(t)>=quality)continue;
      const es=t.map((a,j)=>({a,b:t[(j+1)%3],c:t[(j+2)%3],len:distance(points[a],points[t[(j+1)%3]])})).sort((a,b)=>a.len-b.len);
      const small=es[0];
      const e=[...es].reverse().find(e=>e.len>Math.max(4*minEdge,3*small.len)&&incidence.get(k(e.a,e.b))?.length===1);
      if(!e)continue;
      const item=incidence.get(k(e.a,e.b))[0];if(taken.has(item.i)||ts.length+splits.length>=maxTriangles)continue;
      // Cut near the end incident to the short side instead of bisecting
      // the entire long physical boundary indiscriminately.
      let f=Math.min(.5,2*small.len/e.len);
      if(e.a!==small.a&&e.a!==small.b)f=1-f;
      const p=points[e.a].map((x,j)=>x+(points[e.b][j]-x)*f);
      if(!clear(p,minEdge*(1-1e-9))||splits.some(x=>distance(p,x.p)<minEdge*(1-1e-9)))continue;
      taken.add(item.i);splits.push({item,p});
    }
    for(const {item,p} of splits){const {a,b,c,i}=item,mid=points.length;points.push(p);ts[i]=tri(a,mid,c);ts.push(tri(mid,b,c));n++;}
    if(!n)break;improve();
  }
  return ts.map(t=>t.map(i=>points[i]));
}
