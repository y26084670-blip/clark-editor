import {arcData, equalAreaArcFacet} from './geometry.js';
import {certifyGraph} from './partition.js';
import {EPS, TAU, advance, arcFraction, arcPoint, distance, dot, length, pointSegment, sub, uniqueSorted, unit} from './gapFeatures.js';

export const boundaryProfiles = [
  {id:'balanced', name:'Согласованные границы', outside:0.4, rounding:0.5, free:'chord'},
  {id:'gap', name:'Уточнённая внешняя поверхность', outside:0.16, rounding:0.5, free:'chord'},
  {id:'chords', name:'Хорды на свободных границах', outside:0.4, rounding:'chord', free:'chord'},
  {id:'area', name:'Равноплощадные свободные дуги', outside:0.16, rounding:1, free:1}
];

function addCut(cuts,t) { if(t>1e-10 && t<1-1e-10) cuts.push(t); }

function rayCuts(g,center,phi,cuts) {
  const d=unit(phi), c=sub(g.c,center), along=dot(c,d);
  const across=c[0]*d[1]-c[1]*d[0], disc=g.r*g.r-across*across;
  if(disc<0) return;
  for(const r of [along-Math.sqrt(disc),along+Math.sqrt(disc)]) {
    if(r<=0) continue;
    const p=sub(advance(center,d,r),g.c);
    addCut(cuts,arcFraction(g,Math.atan2(p[1],p[0])));
  }
}

export function boundaryRules(input,controls) {
  const rules=new Map();
  const ensure=e=>{
    if(!rules.has(e.id)) {
      const raw=input.model.edges[e.id];
      rules.set(e.id,{g:arcData(input.model.points[raw.a],input.model.points[raw.b],raw.sweep),
        cuts:[],normals:[],rims:[],rounding:false});
    }
    return rules.get(e.id);
  };
  for(const f of [...controls.faces.values(),...controls.localFaces]) for(const e of f.loops.flat()) if(e.g) ensure(e);
  for(const gap of controls.gaps) {
    if(gap.kind==='radial') {
      for(const side of [gap.inner,gap.outer]) {
        const face=controls.faces.get(side.face), own=[...side.stations,gap.phi];
        for(const e of face.loops.flat()) if(e.g) {
          const rule=ensure(e);
          for(const phi of own) rayCuts(rule.g,side.center,phi,rule.cuts);
        }
        for(const e of side.arcs) ensure(e).rims.push({inside:side.inside,shift:gap.shift,radius:side.radius});
        for(const slot of side.slots) for(const e of slot.walls) if(e.g) ensure(e).rounding=true;
      }
    } else {
      const n=gap.normal, u=[-n[1],n[0]], phi=Math.atan2(u[1],u[0]);
      gap.faces.forEach((id,k)=>{
        for(const e of controls.faces.get(id).loops.flat()) if(e.g) {
          const rule=ensure(e), g=rule.g, v=sub(gap.witness[k],g.c);
          rule.normals.push({n,convex:e.sweep>0});
          for(const angle of [phi,phi+Math.PI]) addCut(rule.cuts,arcFraction(g,angle));
          if(Math.abs(length(v)-g.r)<=EPS) addCut(rule.cuts,arcFraction(g,Math.atan2(v[1],v[0])));
        }
      });
    }
  }
  return rules;
}

// In a monotone strip compare ordinates on the same parallel section.
// For each segment extrema occur at either end or at a parallel circle tangent.
function ordinateError(g,start,sweep,chain,n) {
  const u=[-n[1],n[0]], mid=unit(start+sweep/2), sign=dot(mid,n)>=0?1:-1;
  const ts=chain.map(p=>dot(sub(p,g.c),u)), ys=chain.map(p=>dot(sub(p,g.c),n));
  const dir=Math.sign(ts.at(-1)-ts[0]);
  let largest=0;
  const ordinate=t=>sign*Math.sqrt(Math.max(0,(g.r-Math.abs(t))*(g.r+Math.abs(t))));
  for(let j=1;j<ts.length;j++) {
    const dt=ts[j]-ts[j-1],dy=ys[j]-ys[j-1];
    if(dt*dir < -EPS || Math.abs(ts[j])>g.r+EPS) return Infinity;
    largest=Math.max(largest,Math.abs(ys[j-1]-ordinate(ts[j-1])),Math.abs(ys[j]-ordinate(ts[j])));
    if(Math.abs(dt)<1e-14) continue;
    const slope=dy/dt, t=-sign*g.r*slope/Math.hypot(1,slope);
    if(t>Math.min(ts[j-1],ts[j]) && t<Math.max(ts[j-1],ts[j])) {
      largest=Math.max(largest,Math.abs(ys[j-1]+(t-ts[j-1])*slope-ordinate(t)));
    }
  }
  return largest;
}

function facet(g,start,sweep,mode) {
  const q=Math.abs(sweep)/2, middle=start+sweep/2;
  const points=[advance(g.c,unit(start),g.r)];
  if(mode!=='chord') {
    const radius=mode==='tangent' ? g.r/Math.cos(q) :
      g.r + mode*(g.r*Math.cos(q)+equalAreaArcFacet(g.r,sweep).offset-g.r);
    points.push(advance(g.c,unit(middle),radius));
  }
  points.push(advance(g.c,unit(start+sweep),g.r));
  const near=Math.min(...points.slice(1).map((p,i)=>distance(g.c,pointSegment(g.c,points[i],p))));
  const far=Math.max(...points.map(p=>distance(p,g.c)));
  return {points,error:Math.max(0,g.r-near,far-g.r)};
}

function controlledArc(rule,mode,limit,gapTolerance,remaining) {
  const {g}=rule, cuts=uniqueSorted([0,...rule.cuts,1]);
  const chain=[arcPoint(g,0)];
  let radial=0, projected=0;
  for(let j=1;j<cuts.length;j++) {
    const start=g.start+g.sweep*cuts[j-1], sweep=g.sweep*(cuts[j]-cuts[j-1]);
    let count=Math.max(1,Math.ceil(Math.abs(sweep)/(TAU/4)-1e-12));
    // Use the minimal equal-angle count for the radial bound. Refine again
    // if an oblique parallel section gives a larger ordinate error.
    const unitError=facet(g,0,sweep/count,mode).error;
    if(unitError>limit) count=Math.max(count,Math.floor(count*Math.sqrt(unitError/limit)));
    let complete=false;
    while(!complete) {
      if(count*(mode==='chord'?1:2)+chain.length>remaining) throw Error('Исчерпан бюджет отрезков контура.');
      if(facet(g,0,sweep/count,mode).error>limit) {count++;continue;}
      const part=[], step=sweep/count;
      let largest=0, vertical=0;
      for(let i=0;i<count;i++) {
        const theta=start+i*step, f=facet(g,theta,step,mode);
        largest=Math.max(largest,f.error);
        for(const {n} of rule.normals) vertical=Math.max(vertical,ordinateError(g,theta,step,f.points,n));
        part.push(...f.points.slice(1));
      }
      if(vertical>gapTolerance/2) {count*=2;continue;}
      for(const p of part) chain.push(p);
      radial=Math.max(radial,largest);projected=Math.max(projected,vertical);complete=true;
    }
  }
  if(mode==='tangent') {
    // Consecutive tangent facets share a straight support. Keep its contact
    // point geometrically, without forcing an artificial decomposition edge.
    const compact=[chain[0]];
    for(let j=1;j+1<chain.length;j++) {
      if(distance(chain[j],pointSegment(chain[j],compact.at(-1),chain[j+1]))>1e-11) compact.push(chain[j]);
    }
    compact.push(chain.at(-1));
    return {chain:compact,radial,projected};
  }
  return {chain,radial,projected};
}

export function controlledPolygon(model,baseline,rules,profile,controls,tolerance,refinements) {
  const points=model.points.map(p=>[...p]), edges=[], chains=[], errors=new Map();
  let maxError=0;
  for(const [id,e] of model.edges.entries()) {
    const rule=rules.get(id), g=rule?.g;
    const ids=[e.a];
    let inner=[];
    if(e.sweep && !rule) {
      inner=baseline.chains[id].slice(1,-1).map(i=>baseline.points[i]);
      const geom=arcData(points[e.a],points[e.b],e.sweep);
      maxError=Math.max(maxError,equalAreaArcFacet(geom.r,e.sweep/((inner.length+1)/2)).bound);
    } else if(g) {
      let mode=rule.rounding?profile.rounding:profile.free, limit=tolerance;
      if(rule.normals.length) mode=rule.normals.every(x=>!x.convex)?'tangent':'chord';
      for(const rim of rule.rims) {
        if(rim.inside!==rule.rims[0].inside) throw Error('На общей дуге заданы несовместимые стороны зазоров.');
        mode=rim.inside?'chord':'tangent';
        const incidence=rim.inside?1:Math.sqrt(1-(rim.shift/rim.radius)**2);
        const share=rim.inside?0.60:profile.outside;
        limit=Math.min(limit,controls.gapTolerance*share*incidence);
      }
      limit*=refinements.get(id)??1;
      const f=controlledArc(rule,mode,limit,controls.gapTolerance,30000-edges.length);
      inner=f.chain.slice(1,-1);errors.set(id,{radial:f.radial,projected:f.projected});
      maxError=Math.max(maxError,f.radial);
    }
    for(const p of inner) {ids.push(points.length); points.push(p);}
    ids.push(e.b);chains.push(ids);
    for(let i=1;i<ids.length;i++) edges.push({a:ids[i-1],b:ids[i],sweep:0,source:id});
    if(edges.length>30000) throw Error('Исчерпан бюджет отрезков контура.');
  }
  const poly={points,edges,chains,errors,maxError};
  certifyGraph(poly);
  return poly;
}
