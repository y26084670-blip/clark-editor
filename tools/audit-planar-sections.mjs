// Radial-section audit for coaxial two-magnetic-region FEMM models, such as
// TVV-320. Compares analytic arcs/lines with the actual accepted partition.
// Not a claim of field equivalence or a check of every possible flux section.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {readPlanarSource,preparePlanarGeometry} from '../src/services/planarImport2D/task.js';
import {arcData,reconstructFaces} from '../src/services/planarImport2D/geometry.js';

const TAU=2*Math.PI;
const mod=a=>((a%TAU)+TAU)%TAU;
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
function edge(a,b,sweep=0){return {a,b,v:sub(b,a),g:sweep?arcData(a,b,sweep):null};}
function onArc(g,phi){
  return mod((phi-g.start)*Math.sign(g.sweep))<=Math.abs(g.sweep)+1e-12||
    mod((g.start-phi)*Math.sign(g.sweep))<1e-12;
}
function extrema(es){
  let lo=Infinity,hi=0;
  const take=p=>{const r=Math.hypot(...p);lo=Math.min(lo,r);hi=Math.max(hi,r);};
  for(const e of es){
    take(e.a);take(e.b);
    if(e.g){
      const g=e.g,phi=Math.atan2(g.c[1],g.c[0]);
      for(const a of [phi,phi+Math.PI])if(onArc(g,a))take([g.c[0]+g.r*Math.cos(a),g.c[1]+g.r*Math.sin(a)]);
    }else{
      const t=-dot(e.a,e.v)/dot(e.v,e.v);
      if(t>0&&t<1)take(e.a.map((x,j)=>x+t*e.v[j]));
    }
  }
  return {lo,hi};
}
function intersections(es,d){
  const hit=[];
  for(const e of es){
    if(e.g){
      const g=e.g,cg=dot(g.c,d),disc=g.r*g.r-cross(d,g.c)**2;
      if(disc<0)continue;
      const q=Math.sqrt(disc);
      for(const r of [cg-q,cg+q]){
        if(r<=0)continue;
        if(onArc(g,Math.atan2(r*d[1]-g.c[1],r*d[0]-g.c[0])))hit.push(r);
      }
    }else{
      const den=cross(d,e.v);if(Math.abs(den)<1e-13)continue;
      const r=cross(e.a,e.v)/den,t=cross(e.a,d)/den;
      if(r>0&&t>=-1e-11&&t<1-1e-11)hit.push(r);
    }
  }
  hit.sort((a,b)=>a-b);
  const a=[];
  for(const r of hit)if(!a.length||r-a.at(-1)>1e-7)a.push(r);
  return a;
}
function uniqueAngles(a){
  a.sort((x,y)=>x-y);
  const out=[];
  for(const x of a)if(!out.length||x-out.at(-1)>1e-8)out.push(x);
  if(out.length>1&&out[0]+TAU-out.at(-1)<1e-8)out.pop();
  return out;
}
export function auditRadialSections(input,geom,{samples=7200,stationOffset=1e-7}={}){
  if(input.model.format!=='FEMM'||!Number.isSafeInteger(samples)||samples<1||
    !(Number.isFinite(stationOffset)&&stationOffset>0))throw Error('Invalid radial audit parameters');
  const model=input.model,graph=reconstructFaces(model);
  const magnetic=input.faces.filter(f=>f.kind==='magnetic');
  if(magnetic.length!==2)throw Error('Audit requires exactly two magnetic regions');
  const rows=magnetic.map(f=>{
    const src=graph.faces.find(g=>g.id===f.id),dst=geom.partition.regions.find(g=>g.id===f.id);
    if(!src||src.holes.length!==1||!dst||dst.loops.length!==2)throw Error('Audit requires one annular hole in each region');
    const analytic=[src.outer,...src.holes].map(l=>l.edges.map(e=>edge(model.points[e.a],model.points[e.b],e.sweep)));
    const approximated=dst.loops.map(l=>l.map((p,i)=>edge(p,l[(i+1)%l.length])));
    return {region:f.id+1,name:f.material.name,analytic,approximated,
      envelopes:{analytic:{outer:extrema(analytic[0]),hole:extrema(analytic[1])},
        approximated:{outer:extrema(approximated[0]),hole:extrema(approximated[1])}}};
  }).sort((a,b)=>a.envelopes.analytic.outer.hi-b.envelopes.analytic.outer.hi);
  const kinds=['analytic','approximated'];
  const radialClearanceLowerBound=Object.fromEntries(kinds.map(k=>[k,rows[1].envelopes[k].hole.lo-rows[0].envelopes[k].outer.hi]));
  if(!(radialClearanceLowerBound.analytic>0&&radialClearanceLowerBound.approximated>0))
    throw Error('Radial audit requires disjoint positive radial clearance');
  function stations(angles){
    const summary=kinds.map(()=>({gapMin:Infinity,gapMax:-Infinity,gapSum:0,gapErrSq:0,gapErrMax:0,
      areas:[0,1].map(()=>({min:Infinity,max:0,s:0,errSq:0,errMax:0,relSq:0,relMax:0}))}));
    const edges=rows.map(r=>kinds.map(k=>r[k].flat()));
    let valid=0,invalid=0;
    for(const theta of angles){
      const d=[Math.cos(theta),Math.sin(theta)],values=kinds.map((_,j)=>edges.map(r=>intersections(r[j],d)));
      if(values.some(a=>a.some(x=>x.length===0||x.length%2))){invalid++;continue;}
      const v=values.map(a=>({gap:a[1][0]-a[0].at(-1),thick:a.map(x=>x.reduce((s,p,i)=>s+(i%2?p:-p),0))}));
      if(v.some(x=>!(x.gap>0)||x.thick.some(t=>!(t>0)))){invalid++;continue;}
      valid++;
      for(let j=0;j<kinds.length;j++){
        const a=v[0],b=v[j],r=summary[j],e=b.gap-a.gap;
        r.gapMin=Math.min(r.gapMin,b.gap);r.gapMax=Math.max(r.gapMax,b.gap);r.gapSum+=b.gap;
        r.gapErrSq+=e*e;r.gapErrMax=Math.max(r.gapErrMax,Math.abs(e));
        for(let i=0;i<2;i++){
          const t=b.thick[i],u=r.areas[i],err=t-a.thick[i],rel=err/a.thick[i];
          u.min=Math.min(u.min,t);u.max=Math.max(u.max,t);u.s+=t;u.errSq+=err*err;
          u.errMax=Math.max(u.errMax,Math.abs(err));u.relSq+=rel*rel;u.relMax=Math.max(u.relMax,Math.abs(rel));
        }
      }
    }
    if(!valid)throw Error('No valid radial sections');
    return {valid,invalid,results:summary.map((r,j)=>({kind:kinds[j],gapMin:r.gapMin,gapMax:r.gapMax,gapMean:r.gapSum/valid,
      gapErrorRms:Math.sqrt(r.gapErrSq/valid),gapErrorMax:r.gapErrMax,
      radialMaterialLengths:r.areas.map(a=>({min:a.min,max:a.max,mean:a.s/valid,rmsError:Math.sqrt(a.errSq/valid),maxError:a.errMax,
        rmsRelative:Math.sqrt(a.relSq/valid),maxRelative:a.relMax}))}))};
  }
  const windingAngles=[[],[]];
  for(const l of model.labels.filter(l=>l.circuit>0)){
    const r=Math.hypot(...l.point),a=mod(Math.atan2(l.point[1],l.point[0]));
    windingAngles[r<rows[0].envelopes.analytic.outer.hi?0:1].push(a);
  }
  const centers=windingAngles.map(uniqueAngles),mid=centers.map(a=>a.map((x,i)=>mod((x+(i+1<a.length?a[i+1]:a[0]+TAU))/2)));
  const shifted=a=>a.flatMap(t=>[t-stationOffset,t+stationOffset]);
  return {regions:rows.map(r=>({region:r.region,name:r.name,envelopes:r.envelopes})),
    radialClearanceLowerBound,
    samples:stations(Array.from({length:samples},(_,i)=>(i+.371)*TAU/samples)),
    centerStationCounts:centers.map(x=>x.length),
    centerStations:centers.flat().length?stations(shifted(centers.flat())):null,
    midStations:mid.flat().length?stations(shifted(mid.flat())):null,
    notes:['Gap is radial separation of magnetic regions; through slots it exceeds the nominal mechanical gap.',
      'Radial material length is the sum of all magnetic intervals on the ray; multiply by extrusion length for the corresponding cut area.',
      'Coil-label rays and rays between them are diagnostic geometric stations, not a complete list of physically prescribed mean sections.',
      'Station rays are tested on both sides with the specified small angular offset; invalid or ambiguous intersections are counted.',
      'The radial-envelope difference is a lower bound, sampled extrema are not exact global extrema.']};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const file=process.argv[2]??'public/geometry/TVV320_1.fem',tolerance=Number(process.argv[3]??1),minEdge=Number(process.argv[4]??1);
  const input=readPlanarSource(fs.readFileSync(file,'utf8'),file);
  const geom=preparePlanarGeometry(input,{tolerance,minEdge});
  if(geom.issues.length)throw Error(geom.issues.join('\n'));
  console.log(JSON.stringify({file,tolerance,minEdge,KV:geom.blocks.length,images:geom.physicalBlocks.length,
    report:auditRadialSections(input,geom)},null,2));
}
