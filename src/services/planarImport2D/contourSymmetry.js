import {arcData,polygonArea,convexSection} from './geometry.js';
import {distance,modAngle} from './gapFeatures.js';
import {angularPaths} from './sectorPartition.js';

const TAU=2*Math.PI;
const anglePi=a=>((a%Math.PI)+Math.PI)%Math.PI;
export function reflection(center,angle) {
  const c=Math.cos(2*angle),s=Math.sin(2*angle);
  return p=>{const x=p[0]-center[0],y=p[1]-center[1];return [center[0]+c*x+s*y,center[1]+s*x-c*y];};
}
export function pointKey(p,tol=1e-6){return Math.round(p[0]/tol)+','+Math.round(p[1]/tol);}
export function edgeKey(a,b){const x=pointKey(a),y=pointKey(b);return x<y?x+'|'+y:y+'|'+x;}

function primitive(p,q,sweep) {
  if(!sweep)return {p,q,sweep,mid:[(p[0]+q[0])/2,(p[1]+q[1])/2],length:distance(p,q)};
  const {c,r,start}=arcData(p,q,sweep),a=start+sweep/2;
  return {p,q,mid:[c[0]+r*Math.cos(a),c[1]+r*Math.sin(a)],c,r,start,sweep,length:r*Math.abs(sweep)};
}
function canMerge(a,b,tol){
  if(!!a.c!==!!b.c || distance(a.q,b.p)>tol)return false;
  if(a.c)return Math.sign(a.sweep)===Math.sign(b.sweep) && distance(a.c,b.c)<=tol && Math.abs(a.r-b.r)<=tol;
  return Math.abs(distance(a.p,b.q)-a.length-b.length)<=tol &&
    Math.abs((b.q[0]-a.p[0])*(a.q[1]-a.p[1])-(b.q[1]-a.p[1])*(a.q[0]-a.p[0]))<=tol*(a.length+b.length);
}
function merged(a,b,tol){
  if(!a.c)return primitive(a.p,b.q,0);
  const sweep=a.sweep+b.sweep;
  if(Math.abs(Math.abs(sweep)-TAU)*a.r<tol*4)return {...a,full:true,mid:a.c,q:b.q,length:TAU*a.r,sweep};
  return primitive(a.p,b.q,sweep);
}
function primitives(edges,tol,closed=true){
  const list=[];
  for(const e of edges){
    const b=primitive(e.p,e.q,e.sweep),a=list.at(-1);
    if(a && canMerge(a,b,tol))list[list.length-1]=merged(a,b,tol);
    else list.push(b);
  }
  while(closed && list.length>1 && canMerge(list.at(-1),list[0],tol))list[0]=merged(list.pop(),list[0],tol);
  return list;
}

function matchPrimitives(a,b,reflect,tol){
  if(a.length!==b.length)return false;
  const remaining=new Set(b);
  for(const e of a){
    const m=reflect(e.mid),p=reflect(e.p),q=reflect(e.q);
    const f=[...remaining].find(f=>!!f.c===!!e.c && !!f.full===!!e.full && distance(m,f.mid)<=tol &&
      Math.abs(f.length-e.length)<=tol*6 && (e.full ||
        (distance(p,f.p)<=tol && distance(q,f.q)<=tol || distance(p,f.q)<=tol && distance(q,f.p)<=tol)));
    if(!f)return false;
    remaining.delete(f);
  }
  return true;
}
export function pairedWalls(left,right,center,angle,tol=1e-7){
  return matchPrimitives(primitives(left,tol,false),primitives(right,tol,false),reflection(center,angle),tol);
}

// The line/arc perimeter centroid is invariant under a change in edge
// segmentation. A circular hole is matched by centre and circumference.
export function contourAxes(model,face,tol=1e-7){
  const loops=[face.outer,...face.holes].map(l=>primitives(l.edges.map(e=>({p:model.points[e.a],q:model.points[e.b],sweep:e.sweep})),tol));
  const edges=loops.flat(),perimeter=edges.reduce((s,e)=>s+e.length,0),center=[0,0];
  for(const e of edges){
    const k=e.c&&!e.full?Math.sin(e.sweep/2)/(e.sweep/2):0;
    const mean=e.c?e.c.map((v,i)=>v+k*(e.mid[i]-v)):e.mid;
    center.forEach((_,i)=>center[i]+=mean[i]*e.length/perimeter);
  }
  const longest=edges.filter(e=>!e.full).sort((a,b)=>b.length-a.length)[0];
  const candidates=[];
  if(longest){
    const e=longest,dir=Math.atan2(e.q[1]-e.p[1],e.q[0]-e.p[0]);
    candidates.push(dir,dir+Math.PI/2);
    for(const f of edges)if(!!e.c===!!f.c && Math.abs(e.length-f.length)<=tol*6){
      if(distance(e.mid,f.mid)>tol)candidates.push(Math.atan2(f.mid[1]-e.mid[1],f.mid[0]-e.mid[0])+Math.PI/2);
      else if(distance(center,e.mid)>tol)candidates.push(Math.atan2(e.mid[1]-center[1],e.mid[0]-center[0]));
    }
  }else{
    const off=edges.find(e=>distance(center,e.c)>tol);
    if(!off)return {center,angles:[],circular:true};
    for(const e of edges)if(Math.abs(off.r-e.r)<tol){
      candidates.push(distance(off.c,e.c)>tol?Math.atan2(e.c[1]-off.c[1],e.c[0]-off.c[0])+Math.PI/2:
        Math.atan2(off.c[1]-center[1],off.c[0]-center[0]));
    }
  }
  const unique=[];
  for(const a of candidates.map(anglePi))
    if(!unique.some(v=>Math.abs(Math.sin(v-a))<1e-9))unique.push(a);
  const angles=unique.filter(a=>{
    const mirror=reflection(center,a),holes=new Set(loops.slice(1));
    if(!matchPrimitives(loops[0],loops[0],mirror,tol))return false;
    for(const h of loops.slice(1)){const match=[...holes].find(b=>matchPrimitives(h,b,mirror,tol));if(!match)return false;holes.delete(match);}
    return true;
  });
  return {center,angles:angles.sort((a,b)=>a-b),circular:false};
}

export function polygonIndex(polygons,tol=1e-7){
  const map=new Map(),center=p=>p[0].map((_,k)=>p.reduce((s,x)=>s+x[k]/p.length,0));
  const tile=tol*4;
  for(const p of polygons){
    const key=pointKey(center(p),tile);
    if(!map.has(key))map.set(key,[]);
    map.get(key).push(p);
  }
  return p=>{
    const [x,y]=center(p).map(v=>Math.round(v/tile));
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)
      for(const q of map.get((x+dx)+','+(y+dy))??[]){
        if(q.length!==p.length)continue;
        for(let j=0;j<q.length;j++)for(const d of [-1,1])
          if(p.every((v,i)=>distance(v,q[(j+d*i+2*q.length)%q.length])<=tol))return q;
      }
    return null;
  };
}

export function facetAxes(loops){
  const points=[];
  const converted=loops.map(loop=>{
    const start=points.length;points.push(...loop);
    return {edges:loop.map((_,i)=>({a:start+i,b:start+(i+1)%loop.length,sweep:0}))};
  });
  return contourAxes({points},{outer:converted[0],holes:converted.slice(1)});
}

export function annularQuads(loops,center,tol){
  const local=loops.map(l=>l.map(p=>p.map((v,k)=>v-center[k])));
  const angles=local.flat().map(p=>modAngle(Math.atan2(p[1],p[0]))).sort((a,b)=>a-b);
  const cuts=angles.filter((a,i)=>!i||a-angles[i-1]>1e-10);
  if(cuts.length>1 && cuts[0]+TAU-cuts.at(-1)<1e-10)cuts.pop();
  const [outer,inner]=local.map(p=>angularPaths(p,cuts,tol));
  return outer.map((o,i)=>{
    const q=[o[0],o.at(-1),inner[i].at(-1),inner[i][0]].map(p=>p.map((v,k)=>v+center[k]));
    return polygonArea(q)>0?q:q.reverse();
  });
}
export function splitTriangles(blocks,minEdge,minQuality,quality){
  return blocks.flatMap(p=>{
    if(p.length!==3)return [p];
    const mid=p.map((v,i)=>v.map((x,k)=>(x+p[(i+1)%3][k])/2));
    const center=p[0].map((_,k)=>p.reduce((s,v)=>s+v[k]/3,0));
    const quads=p.map((v,i)=>[v,mid[i],center,mid[(i+2)%3]]);
    return quads.every(q=>convexSection(q) && quality(q)>=minQuality &&
      q.every((x,j)=>distance(x,q[(j+1)%4])>=minEdge*(1-1e-9)))?quads:[p];
  });
}

function clipHalf(poly,c,angle,positive,tol){
  const normal=[-Math.sin(angle),Math.cos(angle)], out=[];
  const height=p=>((p[0]-c[0])*normal[0]+(p[1]-c[1])*normal[1])*(positive?1:-1);
  for(let i=0;i<poly.length;i++){
    const a=poly[i],b=poly[(i+1)%poly.length],ha=height(a),hb=height(b);
    if(ha>=-tol)out.push(a);
    if(ha*hb<0 && Math.abs(ha)>tol && Math.abs(hb)>tol)out.push(a.map((v,k)=>v+(b[k]-v)*ha/(ha-hb)));
  }
  return out.filter((p,i)=>distance(p,out[(i+1)%out.length])>tol);
}

// Construct a fundamental half or wedge, then certify the full original
// region. Unsupported disconnected clips and incompatible faceting fail here.
export function symmetricFacePartition(r,axes,decompose,certify,tol,minEdge,minQuality,quality){
  const {center,angles}=axes, first=angles[0];
  if(!angles.length)return null;
  if(r.loops.length===1 && r.loops[0].length===4 && convexSection(r.loops[0]))return [r.loops[0]];
  const sector=angles.length>1, second=angles[1];
  const loops=r.loops.map(p=>{
    const half=clipHalf(p,center,first,true,tol);
    return sector?clipHalf(half,center,second,false,tol):half;
  }).filter(p=>p.length>=3 && Math.abs(polygonArea(p))>tol*tol);
  if(!loops.length)throw Error('Нет связной фундаментальной области.');
  const sub={id:r.id,loops,polygonArea:loops.reduce((s,p)=>s+polygonArea(p),0)};
  decompose(sub);
  const mirror=reflection(center,first);
  const initial=sub.blocks.flatMap(b=>[b,b.map(mirror).reverse()]);
  const blocks=[];
  for(let k=0;k<angles.length;k++){
    const angle=2*Math.PI*k/angles.length,c=Math.cos(angle),s=Math.sin(angle);
    for(const b of initial)blocks.push(b.map(([x,y])=>[center[0]+c*(x-center[0])-s*(y-center[1]),center[1]+s*(x-center[0])+c*(y-center[1])]));
  }
  if(blocks.some(p=>!convexSection(p)||quality(p)<minQuality||p.some((v,i)=>distance(v,p[(i+1)%p.length])<minEdge*(1-1e-9))))
    throw Error('Фундаментальная область нарушает предел ребра или формы.');
  certify(r.loops,blocks,tol);
  return blocks;
}


// A local protrusion can be symmetric even when the surrounding body has no
// axial symmetry. Consecutive re-entrant corners delimit a candidate root chord.
// The curved source run must reflect exactly before its faceted patch is used.
export function localMirrorPatches(r,model,face,decompose,certify,tol,minEdge,minQuality,quality){
  const src=face.outer.edges.map(e=>({p:model.points[e.a],q:model.points[e.b],sweep:e.sweep}));
  const tangent=(e,atEnd)=>Math.atan2(e.q[1]-e.p[1],e.q[0]-e.p[0])+(atEnd?1:-1)*e.sweep/2;
  const roots=src.flatMap((e,i)=>Math.sin(tangent(e,false)-tangent(src[(i+src.length-1)%src.length],true))< -1e-9?[i]:[]);
  if(roots.length<2)return null;
  const outer=r.loops[0],removed=new Set(),blocks=[],patches=[];
  for(let k=0;k<roots.length;k++){
    const start=roots[k],end=roots[(k+1)%roots.length],n=(end-start+src.length)%src.length;
    if(n<3)continue;
    const a=src[start].p,b=src[end].p,width=distance(a,b);
    if(width<2*minEdge)continue;
    const center=a.map((v,j)=>(v+b[j])/2),angle=anglePi(Math.atan2(b[1]-a[1],b[0]-a[0])+Math.PI/2);
    const path=Array.from({length:n},(_,j)=>src[(start+j)%src.length]),es=primitives(path,tol,false);
    if(!matchPrimitives(es,es,reflection(center,angle),tol*8))continue;
    const ia=outer.findIndex(p=>distance(a,p)<tol*8),ib=outer.findIndex(p=>distance(b,p)<tol*8);
    if(ia<0||ib<0)continue;
    const size=(ib-ia+outer.length)%outer.length,ids=Array.from({length:size+1},(_,j)=>(ia+j)%outer.length);
    const loop=ids.map(j=>outer[j]);
    if(loop.length<3 || polygonArea(loop)<=minEdge**2)continue;
    try{
      const part={id:r.id,loops:[loop],polygonArea:polygonArea(loop)};
      const q=splitTriangles(symmetricFacePartition(part,{center,angles:[angle]},decompose,certify,tol,minEdge,minQuality,quality),minEdge,minQuality,quality);
      certify([loop],q,tol);
      patches.push({center,angle,firstBlock:blocks.length,count:q.length});
      blocks.push(...q);for(const j of ids.slice(1,-1))removed.add(j);
    }catch{/* Another candidate can still be constructed and certified. */}
  }
  if(!patches.length)return null;
  const rest=outer.filter((_,i)=>!removed.has(i));
  const loops=[rest,...r.loops.slice(1)],area=loops.reduce((sum,l)=>sum+polygonArea(l),0);
  if(rest.length<3||area<=tol*tol)return null;
  try{
    const tail={id:r.id,loops,polygonArea:area};decompose(tail);
    blocks.push(...tail.blocks);certify(r.loops,blocks,tol);
    return {blocks,patches};
  }catch{return null;}
}
