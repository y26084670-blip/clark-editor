import {angularPaths} from './sectorPartition.js';
import {convexSection, polygonArea} from './geometry.js';
import {rotateSection} from './symmetry.js';
import {EPS, TAU, distance, length, modAngle, pointSegment, sub, unit} from './gapFeatures.js';

function anglesFor(side, splitPoles) {
  const angles = side.slots.map(s => s.angle), cuts = [];
  const ordinary = side.pitchDeg * TAU / 360;
  for (let i = 0; i < angles.length; i++) {
    const width = modAngle(angles[(i + 1) % angles.length] - angles[i]);
    let pieces = Math.max(1, Math.ceil(width / (Math.PI / 2) - 1e-12));
    if (splitPoles && width > 1.5 * ordinary) pieces = Math.max(pieces, Math.round(width / ordinary));
    if (pieces > 512 || cuts.length + pieces > 2048) throw Error('Слишком много угловых участков для пробного разбиения.');
    for (let k = 0; k < pieces; k++) cuts.push(modAngle(angles[i] + k * width / pieces));
  }
  return cuts.sort((a,b) => a-b);
}

function cleanLoop(points, tol) {
  const loop = points.filter((v,i) => distance(v,points[(i+1) % points.length]) > tol);
  for (let i = 0; i < loop.length && loop.length > 3;) {
    if (distance(loop[i], pointSegment(loop[i], loop[(i+loop.length-1) % loop.length], loop[(i+1) % loop.length])) <= tol) {
      loop.splice(i,1);
      i = 0;
    } else i++;
  }
  return polygonArea(loop) > 0 ? loop : loop.reverse();
}
function sameLoop(a, b, tol) {
  return a.length === b.length && b.some((p,j) => distance(p,a[0]) <= tol &&
    a.every((q,i) => distance(q,b[(j+i) % b.length]) <= tol));
}
function minLength(block) {
  return Math.min(...block.map((v,i) => distance(v,block[(i+1) % block.length])));
}

// Construct one partition in local radial coordinates, then independently certify
// each rotated copy and their union in the original coordinate system.
function partitionSectors(region, origin, cuts, outer, inner, radius, tools) {
  const {decompose, certify, minEdge, minQuality, quality, budget, tol} = tools;
  const cache = [], blocks = [], sectors = [];
  const radial = radius === null ? null : cuts.map(a => unit(a).map(v => v * radius));
  for (let i = 0; i < cuts.length; i++) {
    const j = (i+1) % cuts.length, width = modAngle(cuts[j] - cuts[i]), mid = cuts[i] + width / 2;
    const back = inner ? [...inner[i]].reverse() : [[0,0]];
    const sections = radial ? [[...outer[i], radial[j], radial[i]], [radial[i], radial[j], ...back]] : [[...outer[i], ...back]];
    const families = [];
    for (const points of sections) {
      const loop = cleanLoop(points.map(p => rotateSection(p,-mid)), tol / 8);
      let rep = cache.find(c => sameLoop(c.loop,loop,tol / 8));
      if (!rep) {
        const piece = {id:region.id, loops:[loop], polygonArea:polygonArea(loop)};
        decompose(piece,{bandTrial:false, maxRounds:32, maxTriangles:2000});
        const shortest = Math.min(...piece.blocks.map(minLength)), lowest = Math.min(...piece.blocks.map(quality));
        if (piece.blocks.some(b => !convexSection(b)) || shortest < minEdge*(1-1e-9) || lowest < minQuality) {
          throw Error('Участок '+(i+1)+': ребро '+shortest.toPrecision(4)+' мм, качество '+lowest.toPrecision(4)+'.');
        }
        rep = {id:cache.length+1, loop, blocks:piece.blocks, uses:0};
        cache.push(rep);
      }
      certify([loop],rep.blocks,tol);
      rep.uses++;
      families.push(rep.id);
      for (const block of rep.blocks) {
        blocks.push(block.map(p => {
          const q = rotateSection(p,mid);
          return [q[0]+origin[0], q[1]+origin[1]];
        }));
      }
      if (blocks.length > budget) throw Error('Превышен бюджет физических ШГ.');
    }
    sectors.push({startDeg:cuts[i]*360/TAU, widthDeg:width*360/TAU, families});
  }
  certify(region.loops,blocks,tol);
  return {blocks, detail:{sectors, families:cache.map(c => ({id:c.id, uses:c.uses, blocks:c.blocks.length})), bandRadius:radius}};
}

export function machinePartitions(region, side, execution, decompose, certify, minEdge, minQuality, quality, budget, tol=EPS) {
  const alternatives = [], failures = new Set();
  if (region.loops.length > 2 || side.slots.length < 3) return {alternatives, failures:[]};
  const tools = {decompose, certify, minEdge, minQuality, quality, budget, tol};
  const origin = side.center, loops = region.loops.map(loop => loop.map(p => sub(p,origin)));
  const rlo = loops[1] ? Math.max(...loops[1].map(length)) : 0;
  const rhi = Math.min(...loops[0].map((p,i) => length(pointSegment([0,0],p,loops[0][(i+1) % loops[0].length]))));
  const tryPoleCuts = execution === 'round-wound' && side.role === 'rotor' && side.pitchDeg > 0 &&
    side.exceptionalIntervals.some(span => span.degrees > 1.5 * side.pitchDeg);
  for (const splitPoles of tryPoleCuts ? [false,true] : [false]) {
    let phases;
    try { phases = anglesFor(side,splitPoles); }
    catch (e) { failures.add(e.message); continue; }
    for (const offset of [0,.5,.25]) {
      const cuts = phases.map((a,i) => modAngle(a+offset*modAngle(phases[(i+1) % phases.length]-a))).sort((a,b) => a-b);
      let outer, inner;
      try {
        outer = angularPaths(loops[0],cuts,tol);
        inner = loops[1] ? angularPaths(loops[1],cuts,tol) : null;
      } catch (e) { failures.add(e.message); continue; }
      const cosMin = Math.min(...cuts.map((a,i) => Math.cos(modAngle(cuts[(i+1) % cuts.length]-a) / 2)));
      const bands = [null];
      if (rhi*cosMin > rlo+4*minEdge) bands.push((rhi+rlo/cosMin)/2);
      for (const radius of bands) {
        try {
          const candidate = partitionSectors(region,origin,cuts,outer,inner,radius,tools);
          Object.assign(candidate.detail,{cutPhase:offset, splitPoles});
          alternatives.push(candidate);
        } catch (e) { failures.add(e.message); }
      }
    }
  }
  return {alternatives, failures:[...failures]};
}
