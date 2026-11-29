import {arcData, reconstructFaces} from './geometry.js';

export const TAU = 2 * Math.PI;
export const EPS = 1e-8; // mm, also used by the importer's topology certificate
export const modAngle = a => ((a % TAU) + TAU) % TAU;
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const unit = a => [Math.cos(a), Math.sin(a)];
export const length = v => Math.hypot(v[0], v[1]);
export const distance = (a, b) => length(sub(a, b));
const angleOf = v => Math.atan2(v[1], v[0]);
export const advance = (p, d, t) => [p[0] + d[0] * t, p[1] + d[1] * t];

export function uniqueSorted(values, epsilon = 1e-11) {
  const out = [];
  for (const v of [...values].sort((a, b) => a - b)) {
    if (!out.length || v - out.at(-1) > epsilon) out.push(v);
  }
  return out;
}

export function arcFraction(g, angle) {
  const phi = modAngle((angle - g.start) * Math.sign(g.sweep));
  return TAU - phi < 1e-12 ? 0 : phi / Math.abs(g.sweep);
}

export const arcPoint = (g, t) => advance(g.c, unit(g.start + t * g.sweep), g.r);

export function pointSegment(p, a, b) {
  const v = sub(b, a);
  return advance(a, v, Math.max(0, Math.min(1, dot(sub(p, a), v) / dot(v, v))));
}

export function segment(p, q, sweep = 0, id) {
  const g = sweep ? arcData(p, q, sweep) : null;
  const bounds = [Math.min(p[0],q[0]), Math.min(p[1],q[1]), Math.max(p[0],q[0]), Math.max(p[1],q[1])];
  if (g) for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2;
    if (arcFraction(g, a) > 1 + 1e-12) continue;
    const k = i % 2 + (i < 2 ? 2 : 0);
    bounds[k] = g.c[i % 2] + (i < 2 ? g.r : -g.r);
  }
  return {p, q, g, sweep, id, bounds};
}

function feet(p, edge) {
  if (!edge.g) return [pointSegment(p, edge.p, edge.q)];
  const g = edge.g, v = sub(p, g.c), theta = angleOf(v);
  if (length(v) > EPS && arcFraction(g, theta) <= 1 + 1e-12) return [advance(g.c, unit(theta), g.r)];
  return [edge.p, edge.q];
}

// Source and candidate graphs are certified non-crossing. The remaining
// minima are endpoints/projections or a common normal of two smooth interiors.
export function closestContours(left, right) {
  let best = {value: Infinity};
  function take(p, q) {
    const value = distance(p, q);
    if (value < best.value) best = {value, p, q};
  }
  for (const a of left) for (const b of right) {
    const u = a.bounds, v = b.bounds;
    if (Math.max(u[0]-v[2], v[0]-u[2], u[1]-v[3], v[1]-u[3]) > best.value) continue;
    for (const p of [a.p, a.q]) for (const q of feet(p, b)) take(p, q);
    for (const q of [b.p, b.q]) for (const p of feet(q, a)) take(p, q);
    if (!a.g && !b.g) continue;
    if (a.g && b.g) {
      const d = sub(b.g.c, a.g.c);
      if (length(d) <= EPS) continue; // end projections cover overlapping concentric arcs
      for (const phi of [angleOf(d), angleOf(d) + Math.PI]) {
        if (arcFraction(a.g, phi) > 1 + 1e-12) continue;
        const p = advance(a.g.c, unit(phi), a.g.r);
        for (const q of feet(p, b)) take(p, q);
      }
    } else {
      const circle = a.g || b.g, line = a.g ? b : a;
      const t = sub(line.q, line.p), normal = Math.atan2(t[0], -t[1]);
      for (const phi of [normal, normal + Math.PI]) {
        if (arcFraction(circle, phi) > 1 + 1e-12) continue;
        const p = advance(circle.c, unit(phi), circle.r), q = pointSegment(p, line.p, line.q);
        if (a.g) take(p, q); else take(q, p);
      }
    }
  }
  return best;
}

export function radialRange(edges, center) {
  let min = Infinity, max = 0;
  function take(p) {
    const r = distance(p, center);
    min = Math.min(min, r);
    max = Math.max(max, r);
  }
  for (const e of edges) {
    take(e.p); take(e.q);
    if (!e.g) { take(pointSegment(center, e.p, e.q)); continue; }
    const phi = angleOf(sub(e.g.c, center));
    for (const angle of [phi, phi + Math.PI]) {
      if (arcFraction(e.g, angle) <= 1 + 1e-12) take(advance(e.g.c, unit(angle), e.g.r));
    }
  }
  return {min, max};
}

function supports(face, inside) {
  const result = [];
  for (const loop of inside ? face.loops.slice(0, 1) : face.loops.slice(1)) {
    const groups = [];
    for (const edge of loop) {
      const g = edge.g;
      if (!g || (inside ? g.sweep <= 0 : g.sweep >= 0)) continue;
      let group = groups.find(c => distance(c.center, g.c) <= EPS && Math.abs(c.radius-g.r) <= EPS);
      if (!group) {
        group = {center:g.c, radius:g.r, arcs:[], loop, face:face.id, inside};
        groups.push(group);
      }
      group.arcs.push(edge);
    }
    for (const group of groups) {
      const r = radialRange(loop, group.center);
      if (inside ? r.max <= group.radius + EPS : r.min >= group.radius - EPS) result.push(group);
    }
  }
  return result;
}

const active = (side, angle) => side.arcs.some(e => arcFraction(e.g, angle) <= 1 + 1e-12);
const midAngle = e => modAngle(e.g.start + e.sweep / 2);

function ringPair(inner, outer, minimum) {
  const delta = sub(inner.center, outer.center), shift = length(delta);
  const gap = outer.radius - inner.radius - shift;
  if (gap <= EPS || Math.abs(gap-minimum.value) > 4*EPS) return null;
  const phases = shift > EPS ? [angleOf(delta)] :
    [...inner.arcs.map(midAngle), ...outer.arcs.map(midAngle),
      ...inner.arcs.map(e => e.g.start), ...outer.arcs.map(e => e.g.start)];
  const common = phases.filter(phi => active(inner, phi) && active(outer, phi));
  if (!common.length) return null;
  // Prefer an existing characteristic section on both faces over an extra cut.
  const difference = (a,b) => Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
  const phi = common.find(a => inner.arcs.some(e => difference(a,midAngle(e))<1e-9) &&
    outer.arcs.some(e => difference(a,midAngle(e))<1e-9)) ?? common[0];
  return {kind:'radial', inner, outer, shift, minimum:minimum.value, phi};
}

function addPocketStations(side) {
  const {loop, center} = side, work = new Set(side.arcs.map(e => e.id));
  const indices = loop.map((e,i) => work.has(e.id) ? i : -1).filter(i => i >= 0);
  const slots = [], stations = [];
  for (let k=0; k<indices.length; k++) {
    const i=indices[k], j=indices[(k+1)%indices.length];
    if ((i+1)%loop.length === j) continue;
    const left=loop[i], right=loop[j], sign=Math.sign(left.sweep);
    const a=angleOf(sub(left.q,center)), b=angleOf(sub(right.p,center));
    const opening = modAngle(sign*(b-a));
    if (opening<1e-10 || TAU-opening<1e-10) continue;
    const walls=[];
    for(let m=(i+1)%loop.length;m!==j;m=(m+1)%loop.length) walls.push(loop[m]);
    const l=midAngle(left), r=midAngle(right);
    slots.push({left,right,walls,sweep:sign*modAngle(sign*(r-l)) || sign*TAU});
    stations.push(l,r,modAngle(a+sign*opening/2));
  }
  return {...side, slots, stations:uniqueSorted(stations.map(modAngle))};
}

const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
export function sectionHits(edge,center,d,ray=true) {
  if(edge.g) {
    const g=edge.g,c=sub(g.c,center),b=dot(c,d),disc=g.r*g.r-cross(d,c)**2;
    if(disc<0) return [];
    return [b-Math.sqrt(disc),b+Math.sqrt(disc)].filter(r=>{
      if(ray&&r<=0) return false;
      const p=sub(advance(center,d,r),g.c);
      return arcFraction(g,Math.atan2(p[1],p[0]))<=1+1e-12;
    });
  }
  const a=sub(edge.p,center),v=sub(edge.q,edge.p),den=cross(d,v);
  if(Math.abs(den)<1e-13) return [];
  const r=cross(a,v)/den,t=cross(a,d)/den;
  return (!ray||r>0)&&t>=-1e-12&&t<=1+1e-12?[r]:[];
}

// Between projected vertices and tangencies the crossing order is invariant
// in a non-crossing graph. Check occupied material intervals, including holes.
export function checkInterveningBodies(gap,faces,convert=e=>[e]) {
  if(faces.size<=2) return;
  const radial=gap.kind==='radial',c=radial?gap.inner.center:[0,0];
  const n=radial?null:gap.normal,u=radial?null:[-n[1],n[0]];
  const project=p=>radial?modAngle(angleOf(sub(p,c))):dot(p,u);
  const tangencies=e=>{
    if(!e.g) return [];
    const g=e.g,v=sub(c,g.c);
    let a,b;
    if(radial) {
      const l=length(v);
      if(l<=g.r) return [];
      const alpha=Math.acos(g.r/l); a=angleOf(v)+alpha; b=angleOf(v)-alpha;
    } else {a=angleOf(u); b=a+Math.PI;}
    return [a,b].filter(a=>arcFraction(g,a)<=1).map(a=>project(advance(g.c,unit(a),g.r)));
  };
  const breaks=es=>es.flatMap(e=>[project(e.p),project(e.q),...tangencies(e)]);
  const sides=(radial?[gap.inner.arcs,gap.outer.arcs]:gap.faces.map(i=>faces.get(i).loops.flat()))
    .map(es=>es.flatMap(convert));
  const fixed=sides.flatMap(breaks);
  const lower=radial?radialRange(sides[0],c).min:0;
  const upper=radial?radialRange(sides[1],c).max:0;
  for(const f of faces.values()) {
    if(gap.faces.includes(f.id)) continue;
    const es=f.loops.flat().flatMap(convert);
    if(radial) {
      const range=radialRange(es,c);
      if(range.max<=lower+EPS) continue;
      const boxes=es.map(e=>e.bounds);
      const nearestInBox=[0,1].map(k=>Math.max(0,Math.min(...boxes.map(b=>b[k]))-c[k],c[k]-Math.max(...boxes.map(b=>b[k+2]))));
      if(length(nearestInBox)>upper+EPS) continue;
    }
    const stations=uniqueSorted([...fixed,...breaks(es),...(radial?[0,TAU]:[])]);
    for(let i=1;i<stations.length;i++) {
      const t=(stations[i]+stations[i-1])/2,origin=radial?c:advance(c,u,t),d=radial?unit(t):n;
      const hits=uniqueSorted(es.flatMap(e=>sectionHits(e,origin,d,false)),EPS);
      if(!hits.length) continue;
      const ranges=sides.map(side=>side.flatMap(e=>sectionHits(e,origin,d,radial)));
      if(ranges.some(row=>!row.length)) continue;
      const x=Math.max(...ranges[0]), y=Math.min(...ranges[1]);
      for(let j=1;j<hits.length;j+=2) {
        if(Math.min(y,hits[j])-Math.max(x,hits[j-1])>EPS) {
          throw Error('Рабочий зазор пересекает физическую область '+(f.id+1)+'. Уточните пару областей.');
        }
      }
    }
  }
}

export function prepareControls(input, selected, options) {
  const {areaPercent,localAreaPercent,gapTolerance,pairs} = options;
  if (![areaPercent,localAreaPercent].every(p=>Number.isFinite(p)&&p>=0) ||
      !(Number.isFinite(gapTolerance)&&gapTolerance>0) || !Array.isArray(pairs)) {
    throw Error('Для контроля нужны неотрицательные допуски площади и положительный допуск зазора.');
  }
  const ids = new Set(selected), graph = reconstructFaces(input.model);
  const localIds=options.localFaces??[];
  if(!Array.isArray(localIds)||localIds.some(id=>!Number.isSafeInteger(id)||!graph.faces[id])) {
    throw Error('Укажите существующие области для локального контроля площади.');
  }
  const localSet=new Set(localIds);
  const measured = new Map(graph.faces.filter(f=>ids.has(f.id)||localSet.has(f.id)).map(f=>[f.id,{
    id:f.id, area:f.area, loops:[f.outer,...f.holes].map(l=>l.edges.map(e=>
      segment(input.model.points[e.a],input.model.points[e.b],e.sweep,e.id)))
  }]));
  const faces=new Map(selected.map(id=>[id,measured.get(id)]));
  const localFaces=[...localSet].map(id=>measured.get(id));
  const gaps=[], used=new Set();
  for (const pair of pairs) {
    if (!Array.isArray(pair)||pair.length!==2||pair[0]===pair[1]||pair.some(id=>!faces.has(id))) {
      throw Error('Выберите две разные физические области для каждого зазора.');
    }
    const key=[...pair].sort((a,b)=>a-b).join('/');
    if(used.has(key)) throw Error('Повторная пара областей зазора.');
    used.add(key);
    const [a,b]=pair.map(id=>faces.get(id));
    const minimum=closestContours(a.loops.flat(),b.loops.flat());
    if (!(minimum.value>EPS)) throw Error('Области '+(a.id+1)+' и '+(b.id+1)+' контактируют. Для зазора нужны раздельные тела.');
    let gap;
    for(const [first,second] of [[a,b],[b,a]]) {
      for(const inner of supports(first,true)) for(const outer of supports(second,false)) {
        gap ??= ringPair(inner,outer,minimum);
      }
    }
    if(gap) {
      gap.inner=addPocketStations(gap.inner);
      gap.outer=addPocketStations(gap.outer);
    } else {
      const n=sub(minimum.q,minimum.p).map(x=>x/minimum.value);
      gap={kind:'parallel',normal:n,minimum:minimum.value,witness:[minimum.p,minimum.q]};
    }
    gap.faces=[...pair];
    checkInterveningBodies(gap,faces);
    gaps.push(gap);
  }
  return {faces,localFaces,gaps,areaPercent,localAreaPercent,gapTolerance,pairs:pairs.map(p=>[...p])};
}
