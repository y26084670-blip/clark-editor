import {edgeArea, polygonArea} from './geometry.js';
import {EPS, TAU, advance, arcPoint, checkInterveningBodies, closestContours, distance, modAngle, pointSegment, sectionHits, segment, unit} from './gapFeatures.js';

export function chain(model,poly,e) {
  const ids=poly.chains[e.id], forward=model.points[model.edges[e.id].a]===e.p;
  return (forward?ids:[...ids].reverse()).map(i=>poly.points[i]);
}

function middleParts(points,target) {
  let best=Infinity,index=0;
  for(let i=1;i<points.length;i++) {
    const d=distance(target,pointSegment(target,points[i-1],points[i]));
    if(d<best) {best=d;index=i;}
  }
  if(best>4*EPS) throw Error('Середина рабочего сечения сместилась.');
  return {before:[...points.slice(0,index),target],after:[target,...points.slice(index)]};
}

function lineIntegral(points,origin) {
  return points.slice(1).reduce((a,p,i)=>a+edgeArea(points[i],p,0,origin),0);
}

function slotAreas(model,poly,side,slot) {
  const {left,right,walls,sweep}=slot, center=side.center;
  const a=arcPoint(left.g,.5), b=arcPoint(right.g,.5);
  // Use the same analytic circular cap for both paths, including a full turn
  // if the pocket is bounded by two halves of the same pole.
  const closure=-.5*side.radius**2*sweep;
  const original=edgeArea(a,left.q,left.sweep/2,center)+
    walls.reduce((s,e)=>s+edgeArea(e.p,e.q,e.sweep,center),0)+edgeArea(right.p,b,right.sweep/2,center)+closure;
  const actual=lineIntegral(middleParts(chain(model,poly,left),a).after,center)+
    walls.reduce((s,e)=>s+lineIntegral(chain(model,poly,e),center),0)+
    lineIntegral(middleParts(chain(model,poly,right),b).before,center)+closure;
  return [Math.abs(original), Math.abs(actual)];
}

const roundoffPercent=1e-8;
export function auditBoundaries(input,controls,poly) {
  const regions=[], pockets=[], gaps=[], violations=[], refine=new Map(), polygonEdges=new Map();
  const model=input.model;
  function refineArcs(ids,factor) {
    for(const id of ids) if(model.edges[id].sweep) refine.set(id,Math.min(factor,refine.get(id)??1));
  }
  function checkArea(source,actual,limit,label,edgeIds) {
    if(!(source>EPS*EPS && actual>0)) throw Error('Некорректная площадь: '+label);
    const errorPercent=100*Math.abs(actual-source)/source;
    if(errorPercent>limit+roundoffPercent) {
      violations.push(label+' — ошибка площади '+errorPercent.toPrecision(4)+'% при допуске '+limit+'%.');
      // For a fine circular arc both its area defect and the boundary
      // deviation scale as the square of its angular step. Recheck the result.
      refineArcs(edgeIds,Math.max(.15,Math.min(.75,.9*limit/errorPercent)));
    }
    return {source,actual,errorPercent};
  }
  function edgesFor(id) {
    if(!polygonEdges.has(id)) {
      const values=controls.faces.get(id).loops.flatMap(loop=>loop.flatMap(e=>{
        const p=chain(model,poly,e);
        return p.slice(1).map((q,i)=>segment(p[i],q));
      }));
      polygonEdges.set(id,values);
    }
    return polygonEdges.get(id);
  }
  function faceArea(f,limit) {
    const area=f.loops.reduce((s,loop)=>s+polygonArea(loop.flatMap(e=>chain(model,poly,e).slice(0,-1))),0);
    return {region:f.id+1,...checkArea(f.area,area,limit,'Область '+(f.id+1),f.loops.flat().map(e=>e.id))};
  }
  for(const f of controls.faces.values()) regions.push(faceArea(f,controls.areaPercent));
  const localRegions=controls.localFaces.map(f=>faceArea(f,controls.localAreaPercent));
  const seenSlots=new Set();
  for(const gap of controls.gaps) {
    const converted=new Map();
    checkInterveningBodies(gap,controls.faces,e=>{
      if(!converted.has(e.id)) {
        const p=chain(model,poly,e);
        converted.set(e.id,p.slice(1).map((q,i)=>segment(p[i],q)));
      }
      return converted.get(e.id);
    });
    const [a,b]=gap.faces, measured=closestContours(edgesFor(a),edgesFor(b));
    let widthBound=0;
    if(gap.kind==='radial') {
      const errors=side=>Math.max(0,...side.arcs.map(e=>poly.errors.get(e.id).radial));
      const ri=errors(gap.inner), ro=errors(gap.outer), R=gap.outer.radius, d=gap.shift;
      widthBound=ri+ro*(2*R+ro)/(Math.sqrt((R+ro)**2-d*d)+Math.sqrt(R*R-d*d));
      for(const side of [gap.inner,gap.outer]) for(const [i,slot] of side.slots.entries()) {
        const key=[side.face,slot.left.id,slot.right.id].join('/');
        if(seenSlots.has(key)) continue;
        seenSlots.add(key);
        const values=slotAreas(model,poly,side,slot);
        pockets.push({region:side.face+1,index:i+1,...checkArea(...values,controls.localAreaPercent,
          'Паз '+(i+1)+' области '+(side.face+1),[slot.left.id,...slot.walls.map(e=>e.id),slot.right.id])});
      }
    } else {
      for(const id of gap.faces) widthBound+=Math.max(0,...controls.faces.get(id).loops.flat()
        .map(e=>poly.errors.get(e.id)?.projected??0));
    }
    const minError=Math.abs(measured.value-gap.minimum);
    if(minError>4*EPS || widthBound>controls.gapTolerance+EPS) {
      violations.push('Области '+(a+1)+' и '+(b+1)+': отклонение минимума '+minError.toPrecision(4)+
        ' мм, оценка ошибки ширины '+widthBound.toPrecision(4)+' мм.');
      for(const id of gap.faces) refineArcs(controls.faces.get(id).loops.flat().map(e=>e.id),.25);
    }
    gaps.push({regions:[a+1,b+1],kind:gap.kind,sourceMinimum:gap.minimum,minimum:measured.value,
      widthErrorBound:widthBound,witness:[measured.p,measured.q],
      ...(gap.kind==='parallel'?{normal:gap.normal}:{centers:[gap.inner.center,gap.outer.center]})});
  }
  return {regions,localRegions,pockets,gaps,violations,refine,
    maxAreaPercent:Math.max(0,...regions.map(v=>v.errorPercent)),
    maxPocketPercent:pockets.length?Math.max(...pockets.map(v=>v.errorPercent)):null};
}

// Angular bins from conservative edge bounding boxes keep the diagnostic
// inexpensive. The acceptance certificate above does not depend on sampling.
export function rayIndex(edges,center) {
  const n=180, bins=Array.from({length:n},()=>[]);
  for(const e of edges) {
    const [x0,y0,x1,y1]=e.bounds, [x,y]=center;
    if(x>=x0&&x<=x1&&y>=y0&&y<=y1) {for(const bin of bins) bin.push(e);continue;}
    const angles=[[x0,y0],[x1,y0],[x0,y1],[x1,y1]].map(p=>modAngle(Math.atan2(p[1]-y,p[0]-x))).sort((a,b)=>a-b);
    const jumps=angles.map((v,i)=>(i===3?angles[0]+TAU:angles[i+1])-v);
    const k=jumps.indexOf(Math.max(...jumps)), start=angles[(k+1)%4], finish=start+TAU-jumps[k];
    for(let i=Math.floor(start*n/TAU);i<=Math.floor(finish*n/TAU);i++) bins[i%n].push(e);
  }
  return (theta,d)=>bins[Math.floor(theta*n/TAU)%n].flatMap(e=>sectionHits(e,center,d));
}

export function sampleGap(input,poly,gap,count=7200) {
  const {inner,outer}=gap,center=inner.center;
  const indices=[inner,outer].map(s=>[rayIndex(s.loop,center),rayIndex(s.loop.flatMap(e=>{
    const ps=chain(input.model,poly,e);
    return ps.slice(1).map((q,i)=>segment(ps[i],q));
  }),center)]);
  let workingCount=0,openingCount=0,workingMax=0,openingMax=0,missing=0;
  for(let i=0;i<count;i++) {
    const theta=(i+.371)*TAU/count,d=unit(theta);
    const ranges=indices.map(row=>row.map(query=>query(theta,d)));
    if(ranges.flat().some(h=>!h.length)) {missing++;continue;}
    const [r,p]=ranges[0].map(h=>Math.max(...h)), [s,q]=ranges[1].map(h=>Math.min(...h));
    const error=Math.abs((q-p)-(s-r));
    if(Math.abs(r-inner.radius)<=EPS && Math.abs(distance(advance(center,d,s),outer.center)-outer.radius)<=EPS) {
      workingCount++;workingMax=Math.max(workingMax,error);
    } else {openingCount++;openingMax=Math.max(openingMax,error);}
  }
  return {rays:count,missing,workingCount,openingCount,workingMax:workingCount?workingMax:null,openingMax:openingCount?openingMax:null};
}
