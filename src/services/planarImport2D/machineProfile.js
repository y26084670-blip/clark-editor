import {EPS, TAU, arcPoint, distance, modAngle, radialRange, sub} from './gapFeatures.js';
import {locate} from './geometry.js';
import {rotateSection} from './symmetry.js';

export const machinePositions = [0, 1, 3, 5, 15, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
const degrees = angle => angle * 360 / TAU;
const angle = (point, center) => Math.atan2(point[1] - center[1], point[0] - center[0]);

function groupPitches(pitches, tolerance) {
  const clusters = [];
  for (const pitch of pitches) {
    let cluster = clusters.find(c => Math.abs(c.step - pitch) <= tolerance);
    if (!cluster) {
      cluster = {step:pitch, count:0};
      clusters.push(cluster);
    }
    cluster.count++;
  }
  return clusters.sort((a,b) => b.count - a.count || a.step - b.step);
}

function describeSide(side, role) {
  const {center, radius} = side;
  const prototypes=[];
  const slots = side.slots.map((slot, index) => {
    const start = angle(slot.left.q, center), sign = Math.sign(slot.left.sweep);
    const opening = modAngle(sign * (angle(slot.right.p, center) - start));
    const station=modAngle(start + sign * opening / 2);
    const local=p=>rotateSection(sub(p,center),-station);
    const shape=slot.walls.map(e=>({p:local(e.p),q:local(e.q),sweep:e.sweep}));
    let family=prototypes.findIndex(row=>row.length===shape.length && row.every((e,i)=>
      distance(e.p,shape[i].p)<=EPS && distance(e.q,shape[i].q)<=EPS && Math.abs(e.sweep-shape[i].sweep)<=1e-10));
    if(family<0){family=prototypes.length;prototypes.push(shape);}
    const trace=slot.walls.flatMap(e=>{
      const n=e.g?Math.ceil(Math.abs(e.sweep)/(Math.PI/18)):1;
      return Array.from({length:n},(_,i)=>i?arcPoint(e.g,i/n):e.p);
    }).concat([slot.right.p]);
    return {index:index + 1, angle:station, opening, family:family+1, trace, walls:slot.walls.map(({p,q,sweep})=>({p,q,sweep}))};
  }).sort((a,b) => a.angle - b.angle);
  const pitches = slots.map((s,i) => slots.length === 1 ? TAU : modAngle(slots[(i+1) % slots.length].angle - s.angle));
  const atol = Math.max(1e-10, 8 * EPS / radius);
  const clusters = groupPitches(pitches, atol), common = clusters[0];
  const regular = common && common.count >= 2 && common.count > pitches.length / 2;
  const breaks = pitches.flatMap((p,i) => regular && Math.abs(p-common.step) > atol ? [i] : []);
  const groups = [];
  if (regular && !breaks.length) groups.push(slots.map(s => s.index));
  for (const [k,prev] of breaks.entries()) {
    const end = breaks[(k+1) % breaks.length], group = [];
    let i = prev;
    do { i = (i+1) % slots.length; group.push(slots[i].index); } while (i !== end);
    groups.push(group);
  }
  return {role, region:side.face+1, center:[...center], radius, slots, groups, familyCount:prototypes.length,
    pitchDeg:regular ? degrees(common.step) : null, pitchesDeg:pitches.map(degrees),
    exceptionalIntervals:breaks.map(i => ({after:slots[i].index, before:slots[(i+1)%slots.length].index, degrees:degrees(pitches[i])}))};
}

export function identifyMachine(input, controls, options) {
  if (!['rotating','round-wound'].includes(options.type)) throw Error('Неизвестный тип конструкции.');
  const rotor = options.rotor ?? 'inner', pair = options.pair ?? 0;
  if (!['inner','outer'].includes(rotor) || !Number.isSafeInteger(pair) || !controls.gaps[pair]) {
    throw Error('Укажите рабочую пару и положение ротора.');
  }
  const gap = controls.gaps[pair];
  if (gap.kind !== 'radial') throw Error('В выбранной паре не найдены вложенные круговые рабочие поверхности. Уточните пару или выберите общую геометрию.');
  const angles = options.angles ?? machinePositions;
  if (!Array.isArray(angles) || !angles.length || angles.length > 72 || angles.some(a => !Number.isFinite(a))) {
    throw Error('Задайте от 1 до 72 конечных механических углов в градусах.');
  }
  const anglesDeg = [...new Set([0,...angles.map(a => ((a%360)+360)%360)])].sort((a,b) => a-b);
  const dimensionTolerance = options.dimensionTolerance ?? controls.gapTolerance;
  if (!(Number.isFinite(dimensionTolerance) && dimensionTolerance > 0)) throw Error('Допуск линейных размеров должен быть положительным.');
  const sides = [describeSide(gap.inner, rotor === 'inner' ? 'rotor' : 'stator'),
    describeSide(gap.outer, rotor === 'outer' ? 'rotor' : 'stator')];
  const pockets=[gap.inner,gap.outer].map(side=>side.slots.map(slot=>{
    const points=[...slot.walls.map(e=>e.p),slot.right.p], last=points.length-1;
    const sign=Math.sign(slot.left.sweep);
    const sweep=-sign*modAngle(sign*(angle(slot.right.p,side.center)-angle(slot.left.q,side.center)));
    const edges=points.map((_,i)=>({a:i,b:(i+1)%points.length,sweep:i===last?sweep:slot.walls[i].sweep}));
    return {points,edges};
  }));
  const regions = {rotor:[], stator:[], unassigned:[]}, windings = [];
  for (const face of controls.faces.values()) {
    const edges = face.loops.flat();
    let side;
    if (face.id === gap.inner.face || radialRange(edges,gap.inner.center).max <= gap.inner.radius + EPS) side = sides[0];
    else if (face.id === gap.outer.face || radialRange(edges,gap.outer.center).min >= gap.outer.radius - EPS) side = sides[1];
    regions[side?.role ?? 'unassigned'].push(face.id+1);
    const f = input.faces[face.id];
    if (f.kind === 'current') {
      const label=f.label, index=side?pockets[sides.indexOf(side)].findIndex(p=>locate(label.point,p,p.points,EPS)===1):-1;
      windings.push({region:face.id+1, role:side?.role ?? null, slot:index>=0?index+1:null, circuit:f.circuit ?? null, turns:label.turns, area:f.area});
    }
  }
  return {type:options.type, rotor, pair, anglesDeg, dimensionTolerance, sides, regions, windings,
    movingCenter:[...(rotor === 'inner' ? gap.inner.center : gap.outer.center)], centerOffset:distance(gap.inner.center,gap.outer.center)};
}

export function machineGroup(machine, region) {
  if (machine.regions.rotor.includes(region+1)) return 1;
  if (machine.regions.stator.includes(region+1)) return 2;
  return 0;
}
