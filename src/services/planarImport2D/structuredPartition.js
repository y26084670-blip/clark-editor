import {convexSection, polygonArea} from './geometry.js';
import {pairedWalls} from './contourSymmetry.js';
import {angularPaths} from './sectorPartition.js';
import {rotateSection} from './symmetry.js';
import {transverseQuality} from './qualityPartition.js';
import {distance, modAngle, TAU} from './gapFeatures.js';

const mix = (a,b,t) => [a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])];
const radius = p => Math.hypot(...p);
const ccw = p => polygonArea(p)>0 ? p : p.slice().reverse();
const lengths = p => p.slice(1).map((q,i)=>distance(q,p[i]));
const minSide = p => Math.min(...p.map((v,i)=>distance(v,p[(i+1)%p.length])));

function cleanPath(points,tol) {
  const path=[];
  for(const p of points) {
    if(path.length && distance(path.at(-1),p)<=tol)continue;
    while(path.length>=2) {
      const a=path.at(-2), b=path.at(-1), l=distance(a,p);
      if(!l || Math.abs((b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]))>tol*l ||
        distance(a,b)+distance(b,p)>l+tol)break;
      path.pop();
    }
    path.push(p);
  }
  return path;
}

// Keep every cap corner; subdivide long segments when the opposite cap has
// more corners. Matching by count avoids slivers caused by near-identical angles.
function matchCap(path,n) {
  const sizes=lengths(path), counts=sizes.map(()=>1);
  for(let s=counts.length;s<n;s++){
    let j=0;
    for(let i=1;i<sizes.length;i++)if(sizes[i]/counts[i]>sizes[j]/counts[j]+1e-8)j=i;
    counts[j]++;
  }
  return path.slice(0,-1).flatMap((p,i)=>Array.from({length:counts[i]},(_,j)=>mix(p,path[i+1],j/counts[i]))).concat([path.at(-1)]);
}

function turnSkew(q) {
  let worst=0;
  for(let i=0;i<4;i++){
    const a=q[(i+3)%4], b=q[i], c=q[(i+1)%4];
    const cosine=((a[0]-b[0])*(c[0]-b[0])+(a[1]-b[1])*(c[1]-b[1]))/(distance(a,b)*distance(b,c));
    worst=Math.max(worst,Math.asin(Math.min(1,Math.abs(cosine))));
  }
  return worst;
}

function rowCells(a,b) {
  return a.slice(1).map((_,j)=>ccw([a[j],a[j+1],b[j+1],b[j]]));
}

// Add geometric transition rows on a wall only where the adjacent short step
// or a narrow cap requires them. Long straight portions retain native dp.
function wallStations(wall,target,minEdge,columns,normalRows) {
  const sizes=lengths(wall), result=[wall[0]];
  for(let i=0;i<sizes.length;i++){
    const L=sizes[i], a=wall[i], b=wall[i+1];
    const breaks=[0,L];
    for(const end of [0,1]){
      const adjacent=sizes[end?i+1:i-1];
      if(!adjacent)continue;
      let step=Math.max(2*minEdge,1.4*adjacent), at=0;
      while(step<target && at+step<L*.32) {
        at+=step;breaks.push(end?L-at:at);step*=1.4;
      }
    }
    if(normalRows){
      for(const [at,l] of [[0,a[1]],[L,b[1]]]){
        if(L<=3*l || l<2*minEdge)continue;
        const x=at?L-l:l;
        if(breaks.every(v=>Math.abs(x-v)>Math.max(2*minEdge,l*.35)))breaks.push(x);
      }
    }
    breaks.sort((x,y)=>x-y);
    for(let j=1;j<breaks.length;j++){
      const a0=breaks[j-1], b0=breaks[j];
      const narrow=Math.min(mix(a,b,a0/L)[1],mix(a,b,b0/L)[1])/columns;
      const maxLength=Math.max(4*minEdge, 24*Math.max(minEdge,narrow));
      const n=Math.max(1,Math.ceil((b0-a0)/maxLength-1e-9));
      for(let k=1;k<=n;k++)result.push(mix(a,b,(a0+(b0-a0)*k/n)/L));
    }
  }
  return result;
}

// Find a monotone set of stations on a straight rail opposite a folded wall.
// Every transition is a full row of convex four-sided sections. A shoulder may
// shift its opposite station along the rail, while both physical walls stay fixed.
function fitWing(back,front,wall,settings) {
  const {target,minEdge,minQuality,normalRows}=settings;
  const n=Math.max(back.length,front.length)-1, a=matchCap(back,n), b=matchCap(front,n);
  const w=wallStations(wall,target,minEdge,n,normalRows), ds=lengths(w), L=ds.reduce((s,x)=>s+x,0);
  const start=a[0][0], stop=b[0][0], dir=Math.sign(stop-start);
  if(!dir || n<1)throw Error('Невозможно построить продольную ось полосы.');
  let cumulative=0, states=[{r:start,row:a,worst:0,cost:0}];
  for(let i=1;i<w.length;i++){
    cumulative+=ds[i-1];
    const [x,y]=w[i], projected=x, arc=start+(stop-start)*cumulative/L;
    const candidates=new Set([projected,arc]);
    for(let k=-18;k<=18;k++)candidates.add(projected+k*y/10);
    const final=i===w.length-1, next=[];
    const onStraight=normalRows && Math.min(...wall.map(p=>distance(p,w[i])))>=.75*y;
    for(const r of final?[stop]:onStraight?[projected]:candidates){
      if(!final && ((r-start)*dir<minEdge || (stop-r)*dir<minEdge))continue;
      const row=final?b:Array.from({length:n+1},(_,k)=>mix([r,0],w[i],k/n));
      let best;
      for(const prev of states){
        if((r-prev.r)*dir<minEdge*(1-1e-8))continue;
        const quads=rowCells(prev.row,row);
        if(quads.some(q=>!convexSection(q)||minSide(q)<minEdge*(1-1e-8)||transverseQuality(q)<minQuality))continue;
        const step=Math.abs(r-prev.r), wallStep=ds[i-1];
        const taper=Math.max(step/wallStep,wallStep/step);
        const local=quads.map(q=>Math.tan(turnSkew(q))/Math.tan(35*Math.PI/180));
        // Long straight rows can be divided by native dp. Taper across a row
        // cannot; compare its two longitudinal steps before adding the row.
        const prevStep=prev.step??step;
        const effective=x=>x/Math.max(1,Math.ceil(x/target-1e-9));
        const growth=Math.max(effective(step)/effective(prevStep),effective(prevStep)/effective(step));
        const score=Math.max(...local,taper/2,growth/1.4);
        const worst=Math.max(prev.worst,score);
        const cost=prev.cost+quads.reduce((sum,q,j)=>sum+polygonArea(q)*(local[j]**2+Math.log(taper)**2+Math.log(growth)**2),0);
        if(!best || worst<best.worst-1e-8 || Math.abs(worst-best.worst)<1e-8 && cost<best.cost)
          best={r,row,worst,cost,prev,step};
      }
      if(best)next.push(best);
    }
    if(!next.length)throw Error('Не найден выпуклый ряд у станции '+(i+1)+' из '+w.length+'.');
    states=next;
  }
  const rows=[];
  for(let state=states[0];state;state=state.prev)rows.unshift(state.row);
  const blocks=rows.slice(1).flatMap((row,i)=>{
    const prev=rows[i];
    if(cleanPath(prev,1e-8).length===2 && cleanPath(row,1e-8).length===2){
      const q=ccw([prev[0],prev.at(-1),row.at(-1),row[0]]);
      if(convexSection(q) && transverseQuality(q)>=minQuality)return [q];
    }
    return rowCells(prev,row);
  });
  const end=w.findIndex(p=>distance(p,wall[1])<1e-7);
  if(end<1)throw Error('Не найдена станция дна паза.');
  return {blocks,rail:rows.map(row=>row[0][0]),backRays:[[rows[0][0],rows[end][0]],[rows[0].at(-1),rows[end].at(-1)]]};
}

// A continuous back-iron band has two circumferential tracks. Keep it
// independent of the tooth shoulders so that their bends stop at the band.
function fitBackIron(back,front,wall,settings,guideRadius,radialRows){
  const guide=back.map(p=>p.map(v=>v*guideRadius/radius(p)));
  const tooth=fitWing(guide,front,[guide.at(-1),...wall.slice(1)],settings);
  const rows=Array.from({length:radialRows+1},(_,i)=>back.map((p,k)=>mix(p,guide[k],i/radialRows)));
  const ring=rows.slice(1).flatMap((q,i)=>rowCells(rows[i],q));
  if(ring.some(q=>!convexSection(q)||minSide(q)<settings.minEdge*(1-1e-8)||transverseQuality(q)<settings.minQuality))
    throw Error('Сечение кольцевого слоя не проходит проверку формы.');
  return {blocks:[...ring,...tooth.blocks],rail:[...rows.slice(0,-1).map(row=>row[0][0]),...tooth.rail],
    backRays:[[back[0],tooth.backRays[0][1]],[back.at(-1),tooth.backRays[1][1]]],
    ringRays:[[back[0],guide[0]],[back.at(-1),guide.at(-1)]]};
}

function mirrorSignature(paths,tol) {
  // A signature is just a cache index. Coverage is independently certified.
  return paths.map(p=>p.map(x=>x.map(v=>Math.round(v/tol)).join(',')).join('/')).join('|');
}

function centerBand(back,front,left,right,minEdge,minQuality) {
  if(left.length!==right.length)throw Error('Число станций на сторонах полюса различно.');
  const n=Math.max(back.length,front.length)-1,a=matchCap(back,n),b=matchCap(front,n);
  // The gap cap supplies the angular tracks of the pole. Use exact radial
  // tracks inside the band; account for the independent bore facets at its end.
  const frontAngles=b.map(p=>Math.atan2(p[1],p[0]));
  const rows=left.map((r,i)=>{
    if(i===0)return a;
    if(i===left.length-1)return b;
    return frontAngles.map((ang,j)=>{
      const t=j/n,rr=r+(right[i]-r)*t;
      return [rr*Math.cos(ang),rr*Math.sin(ang)];
    });
  });
  const blocks=rows.slice(1).flatMap((row,i)=>rowCells(rows[i],row));
  if(blocks.some(q=>!convexSection(q)||minSide(q)<minEdge*(1-1e-8)||transverseQuality(q)<minQuality))
    throw Error('Центральная полоса полюса не проходит проверку сечений.');
  return blocks;
}

export function structuredMachineRegion(region,side,{minEdge,minQuality,tol,tolerance,target,budget,certify,transitionTarget=target,normalRows=false,radialRows=1,marginFactor=2,guideInner=true}) {
  if(region.loops.length!==2 || side.slots.length<3)throw Error('Не выделена кольцевая область с пазами.');
  const center=side.center, loops=region.loops.map(p=>p.map(v=>[v[0]-center[0],v[1]-center[1]]));
  const slots=side.slots, pitch=side.pitchDeg*TAU/360, sectors=[], directions=[];
  const angleKey=x=>Math.round(modAngle(x)*1e11) % Math.round(TAU*1e11);
  for(let i=0;i<slots.length;i++){
    const a=slots[i].angle, b=slots[(i+1)%slots.length].angle, width=modAngle(b-a);
    const wide=pitch>0 && width>1.5*pitch;
    const wing=wide?Math.min(width/2,Math.max(pitch/2,.65*Math.max(slots[i].opening,slots[(i+1)%slots.length].opening))):width/2;
    const l=modAngle(a+wing), r=wide?modAngle(b-wing):l;
    directions.push(a,l);if(wide && angleKey(l)!==angleKey(r))directions.push(r);
    sectors.push({a,b,l,r,width,mid:modAngle(a+width/2)});
  }
  const cuts=directions.sort((a,b)=>a-b), indices=new Map(cuts.map((v,i)=>[angleKey(v),i]));
  const paths=loops.map(p=>angularPaths(p,cuts,tol));
  const backIndex=Math.abs(radius(paths[0][0][0])-side.radius)>Math.abs(radius(paths[1][0][0])-side.radius)?0:1;
  const outside=backIndex===0;
  const radii=paths.map(parts=>parts.flat().map(radius));
  const backLimit=outside?Math.min(...radii[backIndex]):Math.max(...radii[backIndex]);
  const depth=outside?Math.max(...radii[1-backIndex]):Math.min(...radii[1-backIndex]);
  const room=Math.abs(backLimit-depth);
  const openings=side.slots.map(s=>side.radius*s.opening).sort((a,b)=>a-b);
  const margin=Math.min(room/3,Math.max(2*minEdge,marginFactor*openings[Math.floor(openings.length/2)]));
  const guideRadius=outside || guideInner?depth+(outside?margin:-margin):null;
  const cache=new Map(),prototypes=[],blocks=[], details=[],backRays=[],ringRays=[];
  const global=q=>q.map(p=>[p[0]+center[0],p[1]+center[1]]);
  function wing(start,axis,sign){
    const index=indices.get(angleKey(start));
    const toLocal=p=>{const [x,y]=rotateSection(p,-axis);return [x,sign*y];};
    const toWorld=p=>rotateSection([p[0],sign*p[1]],axis);
    const local=paths.map(parts=>cleanPath((sign<0?parts[index].slice().reverse():parts[index]).map(toLocal),tol));
    const back=local[backIndex], face=local[1-backIndex];
    let crownEnd=0;
    while(crownEnd+1<face.length && Math.abs(radius(face[crownEnd+1])-side.radius)<=tolerance+tol)crownEnd++;
    if(!crownEnd || crownEnd===face.length-1)throw Error('Не определены рабочая дуга и боковая стенка.');
    const front=face.slice(0,crownEnd+1), wall=[back.at(-1),...face.slice(crownEnd).reverse()];
    const key=mirrorSignature([back,front,wall],tol*8);
    const shape=[back,front,wall],same=rep=>rep && shape.every((path,i)=>path.length===rep.shape[i].length &&
      path.every((point,j)=>distance(point,rep.shape[i][j])<=tol));
    let rep=cache.get(key);
    if(!same(rep))rep=prototypes.find(same);
    if(!rep){
      const settings={minEdge,minQuality,target:transitionTarget,normalRows};
      const mesh=guideRadius===null?fitWing(back,front,wall,settings):fitBackIron(back,front,wall,settings,guideRadius,radialRows);
      rep={...mesh,shape,id:prototypes.length};
      prototypes.push(rep);
    }
    cache.set(key,rep);
    const result=rep.blocks.map(b=>ccw(b.map(toWorld)));
    certify([ccw([...back,...face.slice().reverse()].map(toWorld))],result,tol);
    return {blocks:result,rail:rep.rail,key:rep.id,backRays:rep.backRays.map(ray=>global(ray.map(toWorld))),ringRays:(rep.ringRays??[]).map(ray=>global(ray.map(toWorld)))};
  }
  for(const [j,s] of sectors.entries()){
    const left=wing(s.a,s.l,-1),right=wing(s.r,s.r,1);
    backRays.push(...left.backRays,...right.backRays);ringRays.push(...left.ringRays,...right.ringRays);
    let middle=[];
    if(angleKey(s.l)!==angleKey(s.r)){
      const i=indices.get(angleKey(s.l));
      middle=centerBand(cleanPath(paths[backIndex][i],tol),cleanPath(paths[1-backIndex][i],tol),left.rail,right.rail,minEdge,minQuality);
    }
    blocks.push(...left.blocks.map(global),...middle.map(global),...right.blocks.map(global));
    if(blocks.length>budget)throw Error('Превышен бюджет физических ШГ.');
    const sourceMirror=pairedWalls(slots[j].walls,slots[(j+1)%slots.length].walls,center,s.mid);
    if(sourceMirror && left.key!==right.key)throw Error('Зеркальные стенки исходного контура получили различную огранку или разные станции.');
    details.push({startDeg:s.a*360/TAU,widthDeg:s.width*360/TAU,axisDeg:s.mid*360/TAU,mirrored:sourceMirror && left.key===right.key,
      centralBlocks:middle.length});
  }
  certify(region.loops,blocks,tol);
  return {blocks,detail:{sectors:details,backRays,ringRays,guideRadius,radialRows,commonBackBand:side.familyCount===1,families:prototypes.length,mirroredSectors:details.filter(s=>s.mirrored).length}};
}
