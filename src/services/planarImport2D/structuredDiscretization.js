import {subdivideSection} from './geometry.js';
import {transverseQuality} from './qualityPartition.js';
import {distance,modAngle} from './gapFeatures.js';
import {edgeKey,polygonIndex,reflection} from './contourSymmetry.js';

const EPS=1e-7, DEG=180/Math.PI;
const dimension=(p,i)=>p.length===3 && i===2?1:i%2;
const mean=p=>[0,1].map(k=>p.reduce((s,v)=>s+v[k]/p.length,0));
const compact=p=>p.filter((v,i)=>distance(v,p[(i+1)%p.length])>1e-9);

function pointRegistry(){
  const buckets=new Map();let count=0;
  return p=>{
    const x=Math.floor(p[0]/EPS),y=Math.floor(p[1]/EPS);
    for(let i=x-1;i<=x+1;i++)for(let j=y-1;j<=y+1;j++){
      const found=buckets.get(i+','+j)?.find(q=>distance(q.p,p)<=EPS);
      if(found)return found.id;
    }
    const key=x+','+y,id=count++;
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key).push({p,id});return id;
  };
}

// Unmatched whole sides are checked for positive collinear overlap in a box
// sweep. Point/line coordinates near a rounding boundary keep their contacts.
export function sectionContacts(blocks){
  const point=pointRegistry(),whole=new Map(),pairs=[];
  for(const [block,p] of blocks.entries())for(let side=0;side<p.length;side++){
    const a=p[side],b=p[(side+1)%p.length],length=distance(a,b);
    if(length<EPS)continue;
    const i=point(a),j=point(b),key=i<j?i+','+j:j+','+i;
    const e={a,b,block,side,dim:dimension(p,side),length},same=whole.get(key);
    if(same && distance(same.a,b)<=EPS && distance(same.b,a)<=EPS){
      pairs.push({a:same,b:e,whole:true});whole.delete(key);
    }else whole.set(key,e);
  }
  const remaining=[...whole.values()];
  for(const e of remaining)e.box=[Math.min(e.a[0],e.b[0]),Math.max(e.a[0],e.b[0]),Math.min(e.a[1],e.b[1]),Math.max(e.a[1],e.b[1])];
  remaining.sort((a,b)=>a.box[0]-b.box[0]);
  for(let i=0;i<remaining.length;i++){
    const a=remaining[i],dx=(a.b[0]-a.a[0])/a.length,dy=(a.b[1]-a.a[1])/a.length;
    for(let j=i+1;j<remaining.length && remaining[j].box[0]<=a.box[1]+EPS;j++){
      const b=remaining[j];
      if(b.box[2]>a.box[3]+EPS || b.box[3]<a.box[2]-EPS)continue;
      const pos=p=>(p[0]-a.a[0])*dx+(p[1]-a.a[1])*dy;
      const normal=p=>Math.abs((p[0]-a.a[0])*dy-(p[1]-a.a[1])*dx);
      const start=pos(b.a),end=pos(b.b);
      if(start<=end || Math.min(a.length,start)-Math.max(0,end)<=EPS || normal(b.a)>EPS || normal(b.b)>EPS)continue;
      pairs.push({a,b,whole:Math.abs(end)+Math.abs(start-a.length)<=EPS});
    }
  }
  return pairs;
}

export const gridLimits={angle:35,aspect:4,growth:1.4,centerOffset:.10};
export function cellMetrics(points,center=mean(points)){
  const p=compact(points),sides=p.map((v,i)=>distance(v,p[(i+1)%p.length]));
  let skew=0,cx=0,cy=0,twiceArea=0;
  const [ox,oy]=p[0];
  for(let i=0;i<p.length;i++){
    const u=p[(i+p.length-1)%p.length],v=p[i],w=p[(i+1)%p.length];
    const cosine=((u[0]-v[0])*(w[0]-v[0])+(u[1]-v[1])*(w[1]-v[1]))/(sides[i]*sides[(i+p.length-1)%p.length]);
    skew=Math.max(skew,Math.asin(Math.min(1,Math.abs(cosine)))*DEG);
    const cross=(v[0]-ox)*(w[1]-oy)-(w[0]-ox)*(v[1]-oy);
    twiceArea+=cross;cx+=(v[0]+w[0]-2*ox)*cross;cy+=(v[1]+w[1]-2*oy)*cross;
  }
  const centroid=[ox+cx/(3*twiceArea),oy+cy/(3*twiceArea)], min=Math.min(...sides),max=Math.max(...sides);
  return {area:twiceArea/2,skew,aspect:max/min,min,max,centerOffset:distance(centroid,center)/Math.sqrt(twiceArea/2),triangle:p.length===3};
}
const worstRatio=(m,target)=>Math.max(m.skew/gridLimits.angle,m.aspect/gridLimits.aspect,m.max/target,m.centerOffset/gridLimits.centerOffset,m.triangle?2:0);

function matchSchedule(a,da,b,db){
  const v=[(a.b[0]-a.a[0])/a.length,(a.b[1]-a.a[1])/a.length];
  const start=(b.a[0]-a.a[0])*v[0]+(b.a[1]-a.a[1])*v[1];
  const low=Math.max(0,start-b.length),high=Math.min(a.length,start);
  const nodes=(s,h,n)=>Array.from({length:n+1},(_,i)=>s+i*h/n).filter(t=>t>=low-EPS && t<=high+EPS).sort((x,y)=>x-y);
  const x=nodes(0,a.length,da),y=nodes(start,-b.length,db);
  return x.length>=2 && x.length===y.length && x.every((v,i)=>Math.abs(v-y[i])<=EPS);
}
function growthAtEdge(a,b){
  const thick=e=>2*e.area/(e.length+e.opposite);
  const ratio=thick(a)/thick(b);
  return Math.max(ratio,1/ratio);
}

export function gridAudit(geom,ds,target){
  const byRegion=new Map(),byKind=new Map(),edges=new Map(),polygons=[],blocks=[],owner=[],regions=[],coarse=[],patchCells=new Map();
  const summary=()=>({cells:0,triangles:0,maxSkew:0,maxAspect:0,maxEdge:0,maxGrowth:1,maxCenterOffset:0,area:0,sum:0,maxViolation:0});
  const all=summary(),node=pointRegistry();
  function add(s,m){
    const loss=Math.max(0,worstRatio(m,target)-1);
    s.cells++;s.triangles+=Number(m.triangle);s.maxSkew=Math.max(s.maxSkew,m.skew);s.maxAspect=Math.max(s.maxAspect,m.aspect);
    s.maxCenterOffset=Math.max(s.maxCenterOffset,m.centerOffset);s.maxEdge=Math.max(s.maxEdge,m.max);
    s.area+=m.area;s.sum+=m.area*loss**2;s.maxViolation=Math.max(s.maxViolation,loss);
  }
  for(const [i,b] of geom.blocks.entries())for(const im of b.images){
    if(!byRegion.has(im.region))byRegion.set(im.region,[]);
    if(!byKind.has(b.type.kind))byKind.set(b.type.kind,summary());
    blocks.push(im.points);owner.push(i);regions.push(im.region);
    const patchKey=im.region+'/'+im.originalIndex;
    const group=[];patchCells.set(patchKey,group);
    for(const cell of subdivideSection(im.points,...ds[i])){
      const m=cellMetrics(cell.points,cell.center),p=compact(cell.points),id=polygons.length;
      const entry={p,m,kind:b.type.kind,growth:1};
      polygons.push(entry);byRegion.get(im.region).push(p);group.push(p);
      for(let k=0;k<p.length;k++){
        const a=p[k],z=p[(k+1)%p.length],ia=node(a),ib=node(z),key=ia<ib?ia+','+ib:ib+','+ia,prior=edges.get(key),current={id,area:m.area,length:distance(a,z),
          opposite:p.length===4?distance(p[(k+2)%4],p[(k+3)%4]):0};
        if(prior){
          const ratio=growthAtEdge(prior,current);
          entry.growth=Math.max(entry.growth,ratio);polygons[prior.id].growth=Math.max(polygons[prior.id].growth,ratio);edges.delete(key);
        }else edges.set(key,current);
      }
    }
  }
  for(const {m,kind,growth} of polygons){
    for(const s of [all,byKind.get(kind)]){
      add(s,m);s.maxGrowth=Math.max(s.maxGrowth,growth);
      const base=Math.max(0,worstRatio(m,target)-1),loss=Math.max(base,growth/gridLimits.growth-1);
      s.sum+=m.area*(loss**2-base**2);s.maxViolation=Math.max(s.maxViolation,loss);
    }
  }
  let mismatches=0,partial=0;
  for(const {a,b,whole} of sectionContacts(blocks)){
    if(!whole)partial++;
    if(!matchSchedule(a,ds[owner[a.block]][a.dim],b,ds[owner[b.block]][b.dim])){
      mismatches++;if(coarse.length<8)coarse.push([regions[a.block]+1,regions[b.block]+1]);
    }
  }
  const mirrors=[],rotations=[],localMirrors=[],bands=[];
  for(const r of geom.partition.regions){
    const cells=byRegion.get(r.id),axes=r.contourAxes;
    if(!cells || !axes)continue;
    const find=polygonIndex(cells),transformCount=(set,transform)=>set.reduce((n,p)=>n+Number(!!find(p.map(transform))),0);
    for(const angle of axes.angles.slice(0,2)){
      const matched=transformCount(cells,reflection(axes.center,angle));
      mirrors.push({region:r.id+1,angleDeg:angle*DEG,matched,total:cells.length});
    }
    if(axes.angles.length>=2){
      const a=2*(axes.angles[1]-axes.angles[0]),c=Math.cos(a),s=Math.sin(a),[x,y]=axes.center;
      const matched=transformCount(cells,([u,v])=>[x+(u-x)*c-(v-y)*s,y+(u-x)*s+(v-y)*c]);
      rotations.push({region:r.id+1,angleDeg:a*DEG,matched,total:cells.length});
    }
    for(const patch of r.methodDetail?.patches??[]){
      const local=Array.from({length:patch.count},(_,i)=>patchCells.get(r.id+'/'+(patch.firstBlock+i))??[]).flat();
      localMirrors.push({region:r.id+1,axisDeg:patch.angle*DEG,matched:transformCount(local,reflection(patch.center,patch.angle)),total:local.length});
    }
    if(r.method!=='structured-machine')continue;
    const {sectors,center,backRays,ringRays}=r.methodDetail;
    const selected=sectors.map(()=>[]);
    for(const p of cells){
      const c=mean(p),a=Math.atan2(c[1]-center[1],c[0]-center[0]);
      const i=sectors.findIndex(s=>modAngle(a-s.startDeg/DEG)<s.widthDeg/DEG+1e-10);
      if(i>=0)selected[i].push(p);
    }
    for(const [i,s] of sectors.entries())if(s.mirrored){
      const group=selected[i],local=polygonIndex(group),reflect=reflection(center,s.axisDeg/DEG);
      const matched=group.reduce((n,p)=>n+Number(!!local(p.map(reflect))),0);
      localMirrors.push({region:r.id+1,axisDeg:s.axisDeg,matched,total:group.length});
    }
    const uniqueRays=rays=>[...new Map(rays.map(v=>[edgeKey(...v),v])).values()];
    const full=uniqueRays(backRays),ring=uniqueRays(ringRays),rays=[...full,...ring];
    const minimumRadius=Math.min(...rays.flat().map(p=>distance(p,center)));
    const bins=Math.ceil(2*Math.PI/Math.max(1e-9,2*EPS/Math.max(EPS,minimumRadius))),byAngle=new Map();
    const bin=p=>Math.floor(modAngle(Math.atan2(p[1]-center[1],p[0]-center[0]))*bins/(2*Math.PI))%bins;
    const tracks=rays.map(([a,b])=>{
      const length=distance(a,b),track={a,length,ux:(b[0]-a[0])/length,uy:(b[1]-a[1])/length,nodes:[]},key=bin(a);
      if(!byAngle.has(key))byAngle.set(key,[]);byAngle.get(key).push(track);return track;
    });
    for(const poly of cells)for(const p of poly){
      const sector=bin(p);
      for(let k=-1;k<=1;k++)for(const ray of byAngle.get((sector+k+bins)%bins)??[]){
        const dx=p[0]-ray.a[0],dy=p[1]-ray.a[1],t=dx*ray.ux+dy*ray.uy;
        if(t>=-EPS && t<=ray.length+EPS && Math.abs(dx*ray.uy-dy*ray.ux)<EPS)ray.nodes.push(t);
      }
    }
    const counts=tracks.map(({nodes})=>{
      nodes.sort((x,y)=>x-y);return nodes.filter((v,i)=>!i||v-nodes[i-1]>EPS).length-1;
    });
    const uniqueCounts=ns=>[...new Set(ns)].sort((a,b)=>a-b);
    bands.push({region:r.id+1,rays:full.length,common:r.methodDetail.commonBackBand,divisions:uniqueCounts(counts.slice(0,full.length)),
      ringDivisions:uniqueCounts(counts.slice(full.length)),guideRadius:r.methodDetail.guideRadius});

  }
  const finish=({sum,...s})=>({...s,rmsViolation:s.area?Math.sqrt(sum/s.area):0});
  return {limits:{...gridLimits,target},all:finish(all),byKind:Object.fromEntries([...byKind].map(([k,v])=>[k,finish(v)])),
    contactMismatches:mismatches,partialContacts:partial,exampleRegions:coarse,mirrors,rotations,localMirrors,bands};
}

function integerClasses(parent,root,contacts,owner,blocks,minEdge,maxEO){
  const links=new Map(), multiples=new Map();
  const gcd=(a,b)=>b?gcd(b,a%b):a, lcm=(a,b)=>a/gcd(a,b)*b;
  const add=(i,j,a,b)=>{if(!links.has(i))links.set(i,[]);links.get(i).push({j,a,b});multiples.set(i,lcm(multiples.get(i)??1,a));};
  for(const {a,b,whole} of contacts){
    if(whole)continue;
    const i=root(2*owner[a.block]+a.dim),j=root(2*owner[b.block]+b.dim);
    const limit=Math.min(maxEO,Math.floor(a.length/minEdge+EPS));
    let found=false;
    for(let m=1;m<=limit;m++){
      const n=Math.round(b.length*m/a.length);
      if(n<1 || Math.abs(a.length*n-b.length*m)>EPS*Math.max(m,n) || !matchSchedule(a,m,b,n))continue;
      add(i,j,m,n);add(j,i,n,m);found=true;break;
    }
    if(!found)throw Error('Частичные общие стороны не имеют совместимого равномерного шага в пределах минимального ребра.');
  }
  const seen=new Map(),groups=new Map(),ds=blocks.map(()=>[1,1]);
  for(let k=0;k<parent.length;k++){
    const head=root(k);
    if(!seen.has(head)){
      const scale=new Map([[head,[1,1]]]),queue=[head];let divisor=1;
      for(let n=0;n<queue.length;n++){
        const i=queue[n],[u,v]=scale.get(i);
        const req=multiples.get(i)??1;
        divisor=lcm(divisor,v*req/gcd(u,req));
        if(!Number.isSafeInteger(divisor)||divisor>maxEO)throw Error('Общие стороны требуют чрезмерного числа дискретов.');
        for(const {j,a,b} of links.get(i)??[]){
          const num=u*b,den=v*a,d=gcd(num,den),next=[num/d,den/d],old=scale.get(j);
          if(old && (old[0]!==next[0]||old[1]!==next[1]))throw Error('Несовместимые пропорции общих сторон.');
          if(!old){scale.set(j,next);queue.push(j);}
        }
      }
      for(const [i,[a,b]] of scale)seen.set(i,{head,step:divisor*a/b});
    }
    const {head:group,step}=seen.get(head),i=k>>1,dim=k%2;
    if(!groups.has(group))groups.set(group,new Map());
    const items=groups.get(group);if(!items.has(i))items.set(i,[]);
    items.get(i).push({dim,step});ds[i][dim]=step;
  }
  return {groups,ds};
}

// Repeated images with identical immediate neighbours have identical cell
// metrics. Score each neighbourhood once, multiplying by its physical count.
function contactPatterns(blocks,owner,contacts){
  const sides=blocks.map(p=>p.map(()=>[]));
  function add(a,b,whole){
    const dx=(a.b[0]-a.a[0])/a.length,dy=(a.b[1]-a.a[1])/a.length;
    const start=whole?1:((b.a[0]-a.a[0])*dx+(b.a[1]-a.a[1])*dy)/a.length;
    sides[a.block][a.side].push({kv:owner[b.block],side:b.side,start,span:whole?1:b.length/a.length});
  }
  for(const {a,b,whole} of contacts){add(a,b,whole);add(b,a,whole);}
  const groups=new Map();
  for(let i=0;i<sides.length;i++){
    const rows=sides[i];for(const s of rows)s.sort((a,b)=>a.start-b.start);
    const key=JSON.stringify([owner[i],rows.map(s=>s.map(x=>[x.kv,x.side,Math.round(1e8*x.start),Math.round(1e8*x.span)]))]);
    if(!groups.has(key))groups.set(key,{kv:owner[i],sides:rows,count:0});
    groups.get(key).count++;
  }
  return [...groups.values()];
}
function evaluateGridBlock(b,d,target,minEdge,minQuality){
  const [nu,nv]=d,cells=subdivideSection(b.points,nu,nv),measures=[],external=[[],[],[],[]];
  let max=0,min=Infinity,q=1;
  for(let id=0;id<cells.length;id++){
    const cell=cells[id],p=cell.points,m=cellMetrics(p,cell.center),qual=transverseQuality(p);
    if(!cell.valid||m.min<minEdge*(1-1e-9)||qual<minQuality)return null;
    max=Math.max(max,m.max);min=Math.min(min,m.min);q=Math.min(q,qual);
    const h=p.map((v,k)=>2*m.area/(distance(v,p[(k+1)%4])+(m.triangle?0:distance(p[(k+2)%4],p[(k+3)%4]))));
    measures.push({v:Math.max(0,worstRatio(m,target)-1),area:m.area,h});
    const i=Math.floor(id/nv),j=id%nv;
    if(j===0)external[0].push({id,h:h[0]});
    if(i===nu-1)external[1].push({id,h:h[1]});
    if(j===nv-1)external[2].unshift({id,h:h[2]});
    if(i===0)external[3].unshift({id,h:h[3]});
    for(const [exists,other,k,l] of [[i>0,id-nv,3,1],[j>0,id-1,0,2]])if(exists){
      const a=measures[other],v=Math.max(h[k]/a.h[l],a.h[l]/h[k])/gridLimits.growth-1;
      a.v=Math.max(a.v,v);measures[id].v=Math.max(measures[id].v,v);
    }
  }
  if(b.points.length===3)external.splice(2,1);
  return {measures,external,max,min,q};
}
function qualityScore(states,patterns){
  let worst=0,total=0;
  for(const p of patterns){
    const s=states[p.kv],v=s.measures.map(m=>m.v);
    for(let k=0;k<p.sides.length;k++){
      const boundary=s.external[k];
      for(const other of p.sides[k]){
        const opposite=states[other.kv].external[other.side];
        for(let i=0;i<boundary.length;i++){
          const t=(other.start-(i+.5)/boundary.length)/other.span;
          if(t<=0||t>=1)continue;
          const a=boundary[i],b=opposite[Math.floor(t*opposite.length)],growth=Math.max(a.h/b.h,b.h/a.h);
          v[a.id]=Math.max(v[a.id],growth/gridLimits.growth-1);
        }
      }
    }
    for(let i=0;i<v.length;i++){worst=Math.max(worst,v[i]);total+=p.count*s.measures[i].area*v[i]**2;}
  }
  return [worst,total];
}

// Link both native directions across shared physical sides and across every
// certified reflection. Rotation-packed images already share the same dp.
export function structuredDiscretize(geom,target,ram,reserve,counts,minQuality,maxEO){
  const parent=Array.from({length:geom.blocks.length*2},(_,i)=>i);
  function root(i){while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;}
  function join(i,j){parent[root(i)]=root(j);}
  const blocks=[],owner=[],originalIndex=[],byRegion=new Map();
  for(const [i,b] of geom.blocks.entries())for(const im of b.images){
    const p=im.points,id=blocks.length;blocks.push(p);owner.push(i);originalIndex.push(im.originalIndex);
    if(!byRegion.has(im.region))byRegion.set(im.region,[]);byRegion.get(im.region).push(id);
  }
  const contacts=sectionContacts(blocks);
  for(const {a,b,whole} of contacts)if(whole)join(2*owner[a.block]+a.dim,2*owner[b.block]+b.dim);
  for(const r of geom.partition.regions){
    const ids=byRegion.get(r.id),polys=ids.map(id=>blocks[id]),lookup=polygonIndex(polys),idByPoly=new Map(polys.map((p,i)=>[p,ids[i]]));
    const axes=r.contourAxes;
    function link(id,reflect){
      const p=blocks[id],ref=p.map(reflect),q=lookup(ref);
      if(!q)return;
      for(let j=0;j<p.length;j++){
        const a=ref[j],b=ref[(j+1)%p.length],k=q.findIndex((v,l)=>distance(v,b)<EPS && distance(q[(l+1)%q.length],a)<EPS);
        if(k>=0)join(2*owner[id]+dimension(p,j),2*owner[idByPoly.get(q)]+dimension(q,k));
      }
    }
    if(axes)for(const angle of axes.angles.slice(0,2)){
      const reflect=reflection(axes.center,angle);for(const id of ids)link(id,reflect);
    }
    for(const patch of r.methodDetail?.patches??[]){
      const reflect=reflection(patch.center,patch.angle);
      for(const id of ids)if(originalIndex[id]>=patch.firstBlock && originalIndex[id]<patch.firstBlock+patch.count)link(id,reflect);
    }
    if(r.method==='structured-machine'){
      const detail=r.methodDetail,center=detail.center;
      const sectors=detail.sectors.filter(s=>s.mirrored).map(s=>({...s,reflect:reflection(center,s.axisDeg/DEG)}));
      for(const id of ids){
        const c=mean(blocks[id]),theta=Math.atan2(c[1]-center[1],c[0]-center[0]);
        const sector=sectors.find(s=>modAngle(theta-s.startDeg/DEG)<s.widthDeg/DEG+1e-9);
        if(sector)link(id,sector.reflect);
      }
    }
  }
  const {groups,ds}=integerClasses(parent,root,contacts,owner,geom.blocks,geom.minEdge,maxEO);
  const patterns=contactPatterns(blocks,owner,contacts),cache=geom.blocks.map(()=>new Map());
  function state(i,d){
    const key=d.join(','),memo=cache[i];if(memo.has(key))return memo.get(key);
    const value=evaluateGridBlock(geom.blocks[i],d,target,geom.minEdge,minQuality);memo.set(key,value);return value;
  }
  const fits=rep=>rep.physicalEO<=maxEO && rep.matrixBytes+reserve<=ram;
  if(!fits(counts(geom,ds)))throw Error('RAM недостаточно для начальной согласованной сетки.');
  let current=ds.map((d,i)=>state(i,d));
  if(current.some(x=>!x))throw Error('Исходная сетка нарушает предел ребра или формы.');
  let score=qualityScore(current,patterns),blockedByRam=0,blockedByQuality=0;
  function better(a,b){return a[0]<b[0]-1e-8 || Math.abs(a[0]-b[0])<1e-8 && a[1]<b[1]-1e-6;}
  const list=[...groups.values()];
  function move(d0,s0,items,delta){
    const trial=d0.slice(),states=s0.slice();
    for(const [i,dirs] of items){
      const d=d0[i].slice();
      for(const {dim,step} of dirs){d[dim]+=delta*step;if(d[dim]<step)return null;}
      trial[i]=d;
    }
    const report=counts(geom,trial);
    if(!fits(report)){if(delta>0)blockedByRam++;return null;}
    for(const [i] of items){
      states[i]=state(i,trial[i]);if(!states[i]){blockedByQuality++;return null;}
    }
    return {ds:trial,states,score:qualityScore(states,patterns),eo:report.physicalEO};
  }
  function pick(best,candidate){
    if(!candidate||!better(candidate.score,score))return best;
    if(!best || better(candidate.score,best.score) ||
      !better(best.score,candidate.score) && candidate.eo<best.eo)return candidate;
    return best;
  }
  function accept(next){for(let i=0;i<ds.length;i++)ds[i]=next.ds[i];current=next.states;score=next.score;}
  let exchanges=0;
  while(true){
    let best=null;
    for(const group of list)best=pick(best,move(ds,current,group,1));
    if(best){accept(best);continue;}
    if(exchanges>=4)break;
    // At the RAM limit two individually unfavourable operations can improve
    // the grid together. Try the least costly releases and their feasible uses.
    const releases=list.map((group,i)=>({i,r:move(ds,current,group,-1)})).filter(o=>o.r);
    releases.sort((a,b)=>a.r.score[0]-b.r.score[0]||a.r.score[1]-b.r.score[1]||a.r.eo-b.r.eo);
    const economical=[...releases].sort((a,b)=>a.r.eo-b.r.eo).slice(0,2);
    for(const {i,r} of new Set([...releases.slice(0,6),...economical])){
      best=pick(best,r);
      for(let j=0;j<list.length;j++)if(i!==j)best=pick(best,move(r.ds,r.states,list[j],1));
    }
    if(!best)break;
    accept(best);exchanges++;
  }
  const rep=counts(geom,ds),max=Math.max(...current.map(x=>x.max));
  const unmetBlocks=current.reduce((n,s,i)=>n+(s.max>target*(1+1e-9)?geom.blocks[i].images.length:0),0);
  const audit=gridAudit(geom,ds,target);
  if(audit.contactMismatches)throw Error('Несовпадение узлов на общих сторонах: '+audit.contactMismatches+' ('+JSON.stringify(audit.exampleRegions)+').');
  const inconsistent=audit.bands.find(b=>b.guideRadius!==null && (b.ringDivisions.length!==1 || b.ringDivisions[0]<1) || b.common && (b.divisions.length!==1 || b.divisions[0]<1));
  if(inconsistent)throw Error('Не согласовано число радиальных интервалов полного слоя в области '+inconsistent.region+'.');
  const missing=[...audit.mirrors,...audit.localMirrors,...audit.rotations].find(m=>m.matched!==m.total);
  if(missing)throw Error('Нарушена симметрия ЭО в области '+missing.region+' на оси '+(missing.angleDeg??missing.axisDeg).toFixed(5)+'°.');
  return {ds,report:{...rep,minEdge:Math.min(...current.map(s=>s.min)),maxEdge:max,minQuality:Math.min(...current.map(s=>s.q)),reserveBytes:reserve,
    totalBytes:rep.matrixBytes+reserve,ramBytes:ram,targetEdge:target,adaptedTarget:Math.max(target,max),targetReached:unmetBlocks===0,
    unmetBlocks,blockedByQuality,blockedByRam,grid:audit}};
}
