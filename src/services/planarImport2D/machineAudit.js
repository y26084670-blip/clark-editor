import {chain, rayIndex} from './gapAudit.js';
import {EPS, TAU, advance, arcFraction, arcPoint, closestContours, distance, dot, pointSegment, radialRange, segment, sub, uniqueSorted, unit} from './gapFeatures.js';
import {rotateSection} from './symmetry.js';

function faceted(input,poly) {
  const cache=new Map();
  return edges=>edges.flatMap(edge=>{
    if(!cache.has(edge.id)) {
      const p=chain(input.model,poly,edge);
      cache.set(edge.id,p.slice(1).map((q,i)=>segment(p[i],q)));
    }
    return cache.get(edge.id);
  });
}

// Trim the two walls at the same source radius to measure the tooth at its
// root. The cut is a measurement surface and never becomes a material edge.
function rootParts(edges,center,radius,inside) {
  const parts=[];
  for(const e of edges) {
    const g=e.g, t=[0,1], v=sub(e.q,e.p);
    const at=k=>k===0?e.p:k===1?e.q:g?arcPoint(g,k):advance(e.p,v,k);
    if(!g) {
      const vv=dot(v,v), mid=dot(sub(center,e.p),v)/vv;
      const h2=(radius**2-distance(at(mid),center)**2)/vv;
      if(h2>=0)t.push(mid-Math.sqrt(h2),mid+Math.sqrt(h2));
    }else{
      const d=distance(g.c,center);
      if(d>EPS && d<=g.r+radius && d>=Math.abs(g.r-radius)) {
        const x=(g.r**2-radius**2+d*d)/(2*d*g.r), alpha=Math.atan2(center[1]-g.c[1],center[0]-g.c[0]);
        const delta=Math.acos(Math.max(-1,Math.min(1,x)));
        t.push(arcFraction(g,alpha-delta),arcFraction(g,alpha+delta));
      }
    }
    const cuts=uniqueSorted(t.filter(k=>k>=0&&k<=1));
    for(let i=1;i<cuts.length;i++) {
      const a=cuts[i-1],b=cuts[i];
      if((distance(at((a+b)/2),center)-radius)*(inside?1:-1)>EPS || distance(at(a),at(b))<=EPS)continue;
      parts.push(segment(at(a),at(b),e.sweep*(b-a)));
    }
  }
  return parts;
}

export function checkMachineDimensions(input,poly,limits,machine,audit) {
  const gap=limits.gaps[machine.pair], convert=faceted(input,poly), rows=[];
  for(const side of [gap.inner,gap.outer]) {
    const loops=limits.faces.get(side.face).loops;
    const back=loops.length===2?loops.find(loop=>loop!==side.loop):null;
    for(const [i,slot] of side.slots.entries()) {
      const next=side.slots[(i+1)%side.slots.length];
      function measure(kind,source,actual,edges,radius) {
        const error=Math.abs(actual-source);
        rows.push({region:side.face+1,slot:i+1,kind,source,actual,error,...(radius===undefined?{}:{radius})});
        if(error<=machine.dimensionTolerance+EPS)return;
        audit.violations.push('Область '+(side.face+1)+', паз '+(i+1)+': ошибка линейного размера '+error.toPrecision(4)+' мм.');
        for(const e of edges)if(e.g)audit.refine.set(e.id,Math.min(audit.refine.get(e.id)??1,.4));
      }
      const mouth=distance(slot.left.q,slot.right.p);
      const l=chain(input.model,poly,slot.left), r=chain(input.model,poly,slot.right);
      measure('mouth',mouth,distance(l.at(-1),r[0]),[slot.left,slot.right]);
      if(side.slots.length>1) {
        const walls=[slot.walls,next.walls], facets=walls.map(convert);
        measure('tooth',closestContours(...walls).value,closestContours(...facets).value,walls.flat());
        const depths=walls.map(es=>{const r=radialRange(es,side.center);
          return side.inside?side.radius-r.min:r.max-side.radius;});
        const radius=side.radius+(side.inside?-1:1)*.8*Math.min(...depths);
        const trim=es=>rootParts(es,side.center,radius,side.inside);
        const roots=walls.map(trim), actual=facets.map(trim);
        if(roots.every(row=>row.length)) {
          if(actual.some(row=>!row.length)) {
            audit.violations.push('Исчезло измеряемое корневое сечение зубца области '+(side.face+1)+'.');
            for(const e of walls.flat())if(e.g)audit.refine.set(e.id,.25);
          }else measure('toothRoot',closestContours(...roots).value,closestContours(...actual).value,walls.flat(),radius);
        }
      }
      if(back)measure('yoke',closestContours(slot.walls,back).value,
        closestContours(convert(slot.walls),convert(back)).value,[...slot.walls,...back]);
    }
  }
  return rows;
}

function rotated(edges,center,angle) {
  if(!angle)return edges;
  function turn(p) {
    const q=rotateSection(sub(p,center),angle);
    return [center[0]+q[0],center[1]+q[1]];
  }
  return edges.map(e=>segment(turn(e.p),turn(e.q),e.sweep));
}

function radialProfile(edges, center, outermost, count) {
  const query=rayIndex(edges,center);
  return Array.from({length:count},(_,i)=>{
    const theta=(i+.371)*TAU/count, hits=query(theta,unit(theta));
    return hits.length?(outermost?Math.max(...hits):Math.min(...hits)):NaN;
  });
}

function observationPath(gap, innerEnvelope, outerEnvelope) {
  const ci=gap.inner.center,co=gap.outer.center, offset=sub(co,ci), d2=dot(offset,offset);
  // Midway between the nominal working circles along each ray from the inner centre.
  for(let n=360;n<=5760;n*=2) {
    const nodes=Array.from({length:n},(_,i)=>{
      const u=unit(TAU*i/n), b=dot(offset,u);
      const outer=gap.shift<=EPS?gap.outer.radius:b+Math.sqrt(gap.outer.radius**2-d2+b*b);
      return advance(ci,u,(gap.inner.radius+outer)/2);
    });
    if(nodes.every((p,i)=>distance(p,co)<outerEnvelope-EPS &&
      distance(pointSegment(ci,p,nodes[(i+1)%n]),ci)>innerEnvelope+EPS)) {
      return {count:n,center:ci,radius:(gap.inner.radius+gap.outer.radius)/2,
        concentric:gap.shift<=EPS,nodes:gap.shift<=EPS?null:nodes};
    }
  }
  throw Error('Не удалось разместить линию наблюдения внутри свободного зазора.');
}

// A strictly separated pair of circular envelopes certifies free rotation.
// Euclidean minima below are evaluated on whole facing contours; widths are sampled.
export function checkMachineMotion(input,poly,limits,machine,count=7200) {
  const gap=limits.gaps[machine.pair], convert=faceted(input,poly);
  let innerEnvelope=gap.inner.radius,outerEnvelope=gap.outer.radius;
  const innerRole=machine.sides[0].role;
  if(machine.regions.unassigned.length)throw Error('Между рабочими оболочками есть физические области с неопределённой принадлежностью.');
  for(const face of limits.faces.values()) {
    const inside=machine.regions[innerRole].includes(face.id+1);
    const center=inside?gap.inner.center:gap.outer.center;
    const bounds=radialRange(convert(face.loops.flat()),center);
    if(inside)innerEnvelope=Math.max(innerEnvelope,bounds.max);
    else outerEnvelope=Math.min(outerEnvelope,bounds.min);
  }
  const freeClearance=outerEnvelope-gap.shift-innerEnvelope;
  if(freeClearance<=EPS)throw Error('При повороте не подтверждён свободный промежуток между оболочками тел.');
  const observation=observationPath(gap,innerEnvelope,outerEnvelope);
  const original=[gap.inner.loop,gap.outer.loop], actual=original.map(convert);
  const moving=machine.rotor==='inner'?0:1, fixed=1-moving, center=gap.inner.center;
  const fixedSource=radialProfile(original[fixed],center,fixed===0,count);
  const fixedActual=radialProfile(actual[fixed],center,fixed===0,count);
  const rows=[], directions=Array.from({length:count},(_,i)=>unit((i+.371)*TAU/count));
  for(const angleDeg of machine.anglesDeg) {
    const alpha=angleDeg*TAU/360;
    const es=rotated(original[moving],machine.movingCenter,alpha);
    const ps=rotated(actual[moving],machine.movingCenter,alpha);
    const sourceMinimum=closestContours(es,original[fixed]).value;
    const minimum=closestContours(ps,actual[fixed]).value;
    const a=radialProfile(es,center,moving===0,count),p=radialProfile(ps,center,moving===0,count);
    let workingMax=0,openingMax=0,workingCount=0,openingCount=0,missing=0;
    for(let i=0;i<count;i++) {
      const src=a[i], dst=p[i], f=fixedSource[i], q=fixedActual[i];
      if(![src,dst,f,q].every(Number.isFinite)){missing++;continue;}
      const r=moving===0?src:f, s=moving===0?f:src;
      const error=Math.abs((dst-q)-(src-f));
      if(Math.abs(r-gap.inner.radius)<=EPS && Math.abs(distance(advance(center,directions[i],s),gap.outer.center)-gap.outer.radius)<=EPS) {
        workingCount++;workingMax=Math.max(workingMax,error);
      }else{openingCount++;openingMax=Math.max(openingMax,error);}
    }
    rows.push({angleDeg,sourceMinimum,minimum,minimumError:Math.abs(minimum-sourceMinimum),
      workingCount,openingCount,missing,workingMax:workingCount?workingMax:null,openingMax:openingCount?openingMax:null});
  }
  const valid=rows.every(r=>!r.missing && r.minimumError<=limits.gapTolerance+EPS && (r.workingMax??0)<=limits.gapTolerance+EPS);
  return {valid,rays:count,rows,freeClearance,observation};
}

export function machineObservations(machine,defaultSym) {
  const {count,center,radius,concentric,nodes}=machine.motion.observation;
  const tk=(a,b,sym)=>({name:'Середина рабочего зазора',geoType:2,geo:[0,...a,0,...b,0,0,0,0,0,0],
    dr:[0,0,0],sym,dp:[1,2],indCoil:0,wCoil:0,indMove:0,forceGroup:0});
  if(concentric) {
    const step=TAU/count;
    return [tk([radius,0],[radius*Math.cos(step),radius*Math.sin(step)],
      {...defaultSym,r0:[0,...center],ls:count,yl:360/count})];
  }
  return nodes.map((p,i)=>tk(p,nodes[(i+1)%count],{...defaultSym}));
}
