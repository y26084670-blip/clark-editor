import { parseFemm } from './femm.js';
import { parseDxf } from './dxf.js';
import { reconstructFaces, polygonArea, extrudeSection, subdivideSection } from './geometry.js';
import { certifyGraph, partitionModel, polygonize } from './partition.js';
import {prepareControls} from './gapFeatures.js';
import {boundaryProfiles,boundaryRules,controlledPolygon} from './controlledBoundary.js';
import {auditBoundaries,sampleGap} from './gapAudit.js';
import {identifyMachine,machineGroup} from './machineProfile.js';
import {checkMachineDimensions,checkMachineMotion,machineObservations} from './machineAudit.js';
import {structuredDiscretize} from './structuredDiscretization.js';
import { transverseQuality } from './qualityPartition.js';
import { packPartitionSymmetry } from './postPartitionSymmetry.js';
import { validateKvVerticesDetailed } from '../solver/geometryKv.js';
import {TASK_PLANAR_MODE_FILE} from '../taskStatusService.js';
import { geometryTaskEntries } from '../geometryPreparation.js';
import defaults from '../geometryTaskDefaults.json' with {type:'json'};
import {sha256} from '../sketchRequestService.js';
const MU0=4*Math.PI*1e-7, GIB=2**30, MAX_EO=200000;
// A provisional transverse quality threshold, deliberately not the 3D slenderness.
export const MIN_SECTION_QUALITY=0.05;
const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
export const sectionQuality=transverseQuality;
// In a collapsed quadrilateral, put the shortest side on the base opposite
// the collapsed edge. This changes only vertex numbering, never geometry.
export function orderSection(points){if(points.length!==3)return points;
  const sides=points.map((p,i)=>length(p,points[(i+1)%3]));
  const i=sides.reduce((best,x,k)=>x<sides[best]?k:best,0);
  return points.slice(i).concat(points.slice(0,i));
}
function property(m,k,def=0){const v=Number(m.properties[k]??def);if(!Number.isFinite(v))throw Error(`Материал ${m.name}: некорректный ${k}`);return v;}
function classify(m,l){const material=m.materials[l.material-1],px=property(material,'Mu_x',1),py=property(material,'Mu_y',1);
  if(px!==py||px<1||['H_c','J_im','Sigma','Phi_h','Phi_hx','Phi_hy','LamType','d_lam','NStrands','WireD'].some(k=>property(material,k)!==0)||property(material,'LamFill',1)!==1)throw Error(`Материал ${material.name}: неподдерживаемая физика 2D-A`);
  const j=property(material,'J_re'),c=l.circuit?m.circuits[l.circuit-1]:null,mag=material.bh.length>0||px!==1;
  if(c&&(c.type!==1||c.imag!==0||!Number.isInteger(l.turns)||j!==0))throw Error(`Цепь ${c.name}: требуется последовательная DC-цепь без смешения с заданной J`);
  if(mag&&(c||j!==0))throw Error(`Область ${l.id+1}: одновременные магнитные свойства и заданный ток пока не поддерживаются`);
  if(mag)return {kind:'magnetic',material};
  if(c||j!==0)return {kind:'current',material,current:c?l.turns*c.current:null,density:c?null:j,circuit:c?.name};
  return {kind:'air',material};
}
function checkBoundary(m,graph){if(m.pointProperties.length)throw Error('Точечные граничные условия FEMM пока не поддерживаются');
  for(const b of m.boundaries){const p=b.properties;if(Number(p.BdryType)!==0||['A_0','A_1','A_2','Phi'].some(k=>Number(p[k]??0)!==0))throw Error('Допустима только внешняя граница FEMM A=0 (с отдельным подтверждением открытой области)');}
  const incidence=new Uint32Array(m.edges.length);for(const f of graph.faces)for(const l of [f.outer,...f.holes])for(const e of l.edges)incidence[e.id]++;
  for(const [id,e] of m.edges.entries()){const bc=e.raw[e.kind==='line'?3:4];if(bc>0&&(bc>m.boundaries.length||incidence[id]!==1))throw Error('Внутренняя или неподдерживаемая граница FEMM: '+(id+1));}
}
export function readPlanarSource(source,filename,{unitMm}={}){
  const ext=filename.split('.').at(-1).toLowerCase();if(!['fem','ans','dxf'].includes(ext))throw Error('Выберите FEM, ANS или ASCII DXF');
  const model=ext==='dxf'?parseDxf(source,{unitMm}):parseFemm(source);
  if(ext==='ans'&&!model.solution||ext==='fem'&&model.solution)throw Error('Расширение не соответствует наличию раздела Solution');
  certifyGraph(model);const graph=reconstructFaces(model),meta=new Map();
  if(model.format==='FEMM'){
    checkBoundary(model,graph);
    for(const l of model.labels){const f=graph.faceAt(l.point);if(meta.has(f.id))throw Error('Повторная метка области');meta.set(f.id,{...classify(model,l),label:l});}
    for(const l of model.holes){const f=graph.faceAt(l.point);if(meta.has(f.id))throw Error('Метка отверстия конфликтует с материалом');meta.set(f.id,{kind:'hole'});}
    if(meta.size!==graph.faces.length)throw Error('Не все области FEMM имеют метку');
  }else for(const f of graph.faces)meta.set(f.id,{kind:'unassigned'});
  const faces=graph.faces.map(f=>({id:f.id,area:f.area,...meta.get(f.id)}));
  return {source,filename,ext,model,faces,requiresOpenBoundary:model.format==='FEMM'&&model.boundaries.length>0};
}
function physicalSelection(input,selectedFaces) {
  const selected=input.model.format==='DXF'?selectedFaces:input.faces.filter(f=>!['air','hole'].includes(f.kind)).map(f=>f.id);
  if(!Array.isArray(selected)||!selected.length||selected.some(id=>!input.faces.some(f=>f.id===id)))throw Error('Выберите физические области');
  return selected;
}
export function previewPlanarMachine(input,{selectedFaces,controls,machine}) {
  if(!controls)throw Error('Для распознавания выберите рабочий зазор.');
  return identifyMachine(input,prepareControls(input,physicalSelection(input,selectedFaces),controls),machine);
}
function lexicographic(a,b){
  for(let i=0;i<a.length;i++)if(Math.abs(a[i]-b[i])>1e-8)return a[i]-b[i];
  return 0;
}
const betterGeometry=(a,b)=>a.blocks.length<b.blocks.length || (a.blocks.length===b.blocks.length&&a.physicalBlocks.length<b.physicalBlocks.length);
function buildMachineCandidates(input,partition,minEdge,packSymmetry,machine) {
  const {alternatives,...base}=partition;
  let chosen=assembleGeometry(input,base,minEdge,packSymmetry,machine);
  const comparison={baseKV:chosen.blocks.length,baseImages:chosen.physicalBlocks.length,regions:[]};
  for(const variant of alternatives) {
    const current=chosen, report={region:variant.region+1,failures:variant.failures,trials:[]};
    comparison.regions.push(report);
    for(const option of variant.alternatives) {
      const regions=current.partition.regions.map(r=>r.id!==variant.region?r:
        {...r,blocks:option.blocks,method:'machine-families',methodDetail:option.detail});
      const totalBlocks=regions.reduce((n,r)=>n+r.blocks.length,0);
      if(totalBlocks>base.maxBlocks) continue;
      const candidate=assembleGeometry(input,{...current.partition,regions,totalBlocks},minEdge,packSymmetry,machine);
      report.trials.push({KV:candidate.blocks.length,images:totalBlocks,bandRadius:option.detail.bandRadius,
        cutPhase:option.detail.cutPhase,splitPoles:option.detail.splitPoles,sectors:option.detail.sectors.length,
        families:option.detail.families.length,reused:option.detail.families.filter(f=>f.uses>1).length});
      const tied=candidate.blocks.length===chosen.blocks.length&&totalBlocks===chosen.physicalBlocks.length;
      if(!candidate.issues.length&&(chosen.issues.length||betterGeometry(candidate,chosen)||(tied&&chosen===current))) chosen=candidate;
    }
    const accepted=chosen.partition.regions.find(r=>r.id===variant.region);
    report.chosen=accepted.method;
    if(accepted.method==='machine-families') {
      const d=accepted.methodDetail;
      report.accepted={sectors:d.sectors.length,families:d.families.length,uses:d.families.map(f=>f.uses),
        splitPoles:d.splitPoles,bandRadius:d.bandRadius,cutPhase:d.cutPhase};
    }
  }
  chosen.machine={comparison};
  return chosen;
}
export function preparePlanarGeometry(input,{tolerance,selectedFaces,minEdge=1,packSymmetry=true,controls,machine,layout='compact',grid}={}){
  if(!(minEdge>0&&Number.isFinite(minEdge)))throw Error('Минимальное ребро должно быть положительным');
  const selected=physicalSelection(input,selectedFaces);
  if(!(tolerance>0&&Number.isFinite(tolerance))) throw Error('Геометрический допуск должен быть положительным.');
  const options={tolerance,selectedFaces:selected,minBlockEdge:minEdge,minQuality:MIN_SECTION_QUALITY};
  if(machine&&machine.type!=='general'&&!controls)throw Error('Для электрической машины требуется выбрать рабочий зазор.');
  if(!['compact','structured'].includes(layout))throw Error('Неизвестный способ разбиения.');
  const structured=layout==='structured';
  const settings=grid??{targetEdge:25,ramGiB:1,reserveGiB:.125};
  if(structured && (![settings.targetEdge,settings.ramGiB,settings.reserveGiB].every(Number.isFinite) || settings.targetEdge<=0 ||
    settings.reserveGiB<0 || settings.ramGiB<=settings.reserveGiB))throw Error('Некорректный шаг ЭО или бюджет RAM.');
  function buildOne(controlled,plan,transitionTarget,normalRows=false,marginFactor=2,guideInner=true){
    const p=partitionModel(input.model,{...options,controlled,machine:plan,
      structured:structured?{...settings,transitionTarget,normalRows,marginFactor,guideInner}:null});
    if(!structured)return plan?buildMachineCandidates(input,p,minEdge,packSymmetry,plan):assembleGeometry(input,p,minEdge,packSymmetry);
    const geom=assembleGeometry(input,p,minEdge,packSymmetry,plan);
    if(geom.issues.length)throw Error(geom.issues[0]);
    geom.layout=layout;
    if(plan)geom.machine={...plan};
    geom.discretization=structuredDiscretize(geom,settings.targetEdge,settings.ramGiB*GIB,settings.reserveGiB*GIB,counts,MIN_SECTION_QUALITY,MAX_EO);
    return geom;
  }
  function build(controlled,plan){
    if(!structured || !plan?.sides.some(s=>s.slots.length>=3))return buildOne(controlled,plan,settings.targetEdge);
    const faces=selected.map(id=>input.faces[id]),area=faces.reduce((s,f)=>s+f.area,0);
    const share=kind=>faces.filter(f=>f.kind===kind).reduce((s,f)=>s+f.area,0)/area;
    const m=share('magnetic'),j=share('current'),coef=input.model.format==='DXF'?36:8*m*(2*m+j);
    const uniformCapacity=Math.min(MAX_EO,Math.sqrt((settings.ramGiB-settings.reserveGiB)*GIB/coef));
    const spacing=Math.max(settings.targetEdge,Math.sqrt(area/uniformCapacity));
    let best;const trials=[],failures=[];
    // Bounded geometric progression around the requested spacing, not tied to
    // a machine size, a slot count, or the input file. Score the expanded EO.
    for(const [scale,normalRows,marginFactor,guideInner] of [[.8,true,1,true],[.8,true,2,false],[1,true,2,true],[.8,false,1.4,true],[.8,false,2.8,true],[.8,false,1.4,false],[.8,false,2,false],[1,false,1.4,false]]){
      const transitionTarget=spacing*scale;
      try{
        const g=buildOne(controlled,plan,transitionTarget,normalRows,marginFactor,guideInner),rep=g.discretization.report;
        const score=[rep.grid.all.maxViolation,rep.grid.all.rmsViolation,g.blocks.length,rep.physicalEO];
        const row={transitionTarget,normalRows,marginFactor,guideInner,maxViolation:score[0],rmsViolation:score[1],KV:score[2],EO:score[3]};
        trials.push(row);
        if(!best || lexicographic(score,best.score)<0)best={g,score,row};
      }catch(e){failures.push({transitionTarget,normalRows,marginFactor,guideInner,reason:e.message});}
    }
    if(!best)throw Error([...new Set(failures.map(f=>f.reason))].join(' '));
    best.g.partition.structuredTrials={chosen:best.row,trials,failures};
    return best.g;
  }
  if(!controls) return build();

  const limits=prepareControls(input,selected,controls), rules=boundaryRules(input,limits);
  const plan=machine&&machine.type!=='general'?identifyMachine(input,limits,{dimensionTolerance:tolerance,...machine}):null;
  const baseline=polygonize(input.model,tolerance), trials=[], failures=[];
  let best;
  const requested=controls.profile??'auto';
  const profiles=boundaryProfiles.filter((p,i)=>requested==='auto'?(rules.size>0||i===0):p.id===requested);
  if(!profiles.length) throw Error('Неизвестный вариант аппроксимации.');
  for(const profile of profiles) {
    const refine=new Map();
    try {
      for(let step=0;step<8;step++) {
        const poly=controlledPolygon(input.model,baseline,rules,profile,limits,tolerance,refine);
        const audit=auditBoundaries(input,limits,poly);
        const dimensions=plan?checkMachineDimensions(input,poly,limits,plan,audit):null;
        if(audit.violations.length) {
          if(step===7||!audit.refine.size) throw Error(audit.violations[0]);
          for(const [id,factor] of audit.refine) {
            const next=step<2?factor:Math.min(factor,.25);
            refine.set(id,(refine.get(id)??1)*next);
          }
          continue;
        }
        const geom=build({poly,areaPercent:limits.areaPercent},plan);
        if(geom.issues.length) throw Error(geom.issues[0]);
        const motion=plan?checkMachineMotion(input,poly,limits,plan):null;
        if(motion&&!motion.valid) {
          if(step===7)throw Error('Геометрия не выдерживает допуск зазора на заданных углах.');
          const g=limits.gaps[plan.pair];
          for(const edge of [...g.inner.loop,...g.outer.loop])if(edge.g)refine.set(edge.id,(refine.get(edge.id)??1)*.25);
          continue;
        }
        const trial={id:profile.id,profile:profile.name,refinements:step,KV:geom.blocks.length,images:geom.physicalBlocks.length,
          maxAreaPercent:audit.maxAreaPercent,maxPocketPercent:audit.maxPocketPercent,
          widthBound:Math.max(0,...audit.gaps.map(g=>g.widthErrorBound))};
        if(structured){
          const {report}=geom.discretization;
          Object.assign(trial,{maxViolation:report.grid.all.maxViolation,rmsViolation:report.grid.all.rmsViolation,EO:report.physicalEO});
        }
        const score=t=>structured?[t.maxViolation,t.rmsViolation,t.KV,t.EO,t.widthBound]:[t.KV,t.images,t.widthBound];
        if(!best || lexicographic(score(trial),score(best.trial))<0){
          if(plan)geom.machine={...plan,dimensions,motion,...(geom.machine.comparison?{comparison:geom.machine.comparison}:{})};
          best={geom,poly,audit,trial};
        }
        trials.push(trial);
        break;
      }
    } catch(e) {failures.push(profile.name+' — '+e.message);}
  }
  if(!best) throw Error('Не найдено допустимое разбиение. '+failures.join(' '));
  const {geom,poly,audit,trial}=best;
  for(const [i,gap] of limits.gaps.entries()) if(gap.kind==='radial') {
    audit.gaps[i].sample=sampleGap(input,poly,gap);
  }
  geom.constraints={limits:{areaPercent:limits.areaPercent,localAreaPercent:limits.localAreaPercent,gapTolerance:limits.gapTolerance},
    chosen:trial,trials,failures,regions:audit.regions,localRegions:audit.localRegions,pockets:audit.pockets,gaps:audit.gaps};
  return geom;
}

function assembleGeometry(input,partition,minEdge,packSymmetry,machine) {
  const byId=new Map(input.faces.map(f=>[f.id,f])),raw=[];
  if(machine)for(const r of partition.regions)byId.set(r.id,{...byId.get(r.id),machineGroup:machineGroup(machine,r.id)});
  for(const r of partition.regions)for(const [index,p] of r.blocks.entries()){
    const points=orderSection(p);
    raw.push({points,region:r.id,index,quality:sectionQuality(points),type:byId.get(r.id)});
  }
  if(raw.length!==partition.totalBlocks)throw Error('Physical partition count mismatch');
  // Unassigned DXF bodies must remain separately editable.
  const {blocks,physicalBlocks,symmetry}=packPartitionSymmetry(raw,partition.regions,{
    enabled:packSymmetry&&input.model.format==='FEMM',minBlockEdge:minEdge,minQuality:MIN_SECTION_QUALITY});
  if(physicalBlocks.length!==partition.totalBlocks)throw Error('Physical block count changed during symmetry packing');
  const vertices=physicalBlocks.flatMap(b=>b.points),lo=[0,1].map(k=>vertices.reduce((v,p)=>Math.min(v,p[k]),Infinity)),hi=[0,1].map(k=>vertices.reduce((v,p)=>Math.max(v,p[k]),-Infinity));
  const lowQuality=physicalBlocks.filter(b=>b.quality<MIN_SECTION_QUALITY).length;
  const small=physicalBlocks.filter(b=>b.points.some((p,i)=>length(p,b.points[(i+1)%b.points.length])<minEdge*(1-1e-9))).length;
  const issues=[];if(lowQuality)issues.push(`${lowQuality} из ${physicalBlocks.length} образов ШГ не проходят пробный порог качества сечения ${MIN_SECTION_QUALITY}. Нужна другая декомпозиция.`);
  if(small)issues.push(`${small} образов ШГ имеют ребро меньше ${minEdge} мм.`);
  return {input,partition,symmetry,blocks,physicalBlocks,minEdge,lowQuality,small,issues,lo,hi,minLength:2*Math.max(...hi.map((x,i)=>x-lo[i])),minQuality:physicalBlocks.reduce((q,b)=>Math.min(q,b.quality),Infinity)};
}

function counts(geom,ds){let nj=0,nm=0,all=0;for(let i=0;i<ds.length;i++){const n=ds[i][0]*ds[i][1]*geom.blocks[i].images.length;all+=n;if(geom.blocks[i].type.kind==='magnetic')nm+=n;else if(geom.blocks[i].type.kind==='current')nj+=n;}
  const draft=geom.input.model.format==='DXF',rows=draft?3*all:2*nm,cols=draft?3*all:2*nm+nj;
  return {physicalEO:all,independentEO:all,nM:nm,nJ:0,NM:nm,NJ:nj,scenario:draft,rows,cols,matrixBytes:4*rows*cols};}
// Allocate subdivisions preferentially to the largest actual transverse
// edges. Do not spend RAM on subdivisions that will later be discarded.
function discretize(geom,target,ram,reserve){
  const ds=geom.blocks.map(()=>[1,1]),draft=geom.input.model.format==='DXF';
  let {physicalEO:all,nM:nm,NJ:nj}=counts(geom,ds);
  const bytes=(a,m,j)=>draft?36*a*a:4*(2*m)*(2*m+j);
  const fits=(a,m,j)=>a<=MAX_EO&&bytes(a,m,j)+reserve<=ram;
  if(!fits(all,nm,nj))throw Error('RAM недостаточно даже при dp=1×1×1');
  function evaluate(p,d){if(d[0]*d[1]>MAX_EO)return null;
    const cells=subdivideSection(p,...d);let min=Infinity,max=0,q=1;
    for(const c of cells){const quality=sectionQuality(c.points);if(!c.valid||c.minEdge<geom.minEdge*(1-1e-9)||quality<MIN_SECTION_QUALITY)return null;
      min=Math.min(min,c.minEdge);q=Math.min(q,quality);for(let j=0;j<c.points.length;j++)max=Math.max(max,length(c.points[j],c.points[(j+1)%c.points.length]));}
    return {d,min,max,q,n:cells.length};
  }
  const states=geom.blocks.map(b=>{const s=evaluate(b.points,[1,1]);if(!s)throw Error('Недопустимый ЭО в области '+(b.region+1));return s;});
  // Binary max heap keyed by the largest physical edge, then block index.
  const heap=[],larger=(a,b)=>a.max>b.max||a.max===b.max&&a.i<b.i;
  function push(v){let i=heap.length;heap.push(v);while(i){const p=(i-1)>>1;if(!larger(heap[i],heap[p]))break;[heap[i],heap[p]]=[heap[p],heap[i]];i=p;}}
  function pop(){const a=heap[0],z=heap.pop();if(heap.length){heap[0]=z;let i=0;for(;;){let j=2*i+1;if(j>=heap.length)break;if(j+1<heap.length&&larger(heap[j+1],heap[j]))j++;if(!larger(heap[j],heap[i]))break;[heap[i],heap[j]]=[heap[j],heap[i]];i=j;}}return a;}
  states.forEach((s,i)=>{if(s.max>target*(1+1e-9))push({i,max:s.max});});
  let blockedByQuality=0,blockedByRam=0;
  while(heap.length){const {i}=pop(),s=states[i],b=geom.blocks[i],p=b.points,[u,v]=s.d;
    const candidates=[];for(const d of [[u+1,v],[u,v+1],[u+1,v+1],[u+2,v],[u,v+2]]){
      const add=(d[0]*d[1]-s.n)*b.images.length;if(all+add>MAX_EO)continue;
      const r=evaluate(p,d);if(!r||r.max>=s.max*(1-1e-10))continue;
      candidates.push({...r,add});
    }
    if(!candidates.length){blockedByQuality+=b.images.length;continue;}
    const available=candidates.filter(r=>fits(all+r.add,nm+(b.type.kind==='magnetic'?r.add:0),nj+(b.type.kind==='current'?r.add:0)));
    if(!available.length){blockedByRam+=b.images.length;continue;}
    // Prefer the best decrease per additional EO, with a deterministic tie.
    available.sort((a,b)=>(s.max-b.max)/b.add-(s.max-a.max)/a.add||a.max-b.max||a.add-b.add||a.d[0]-b.d[0]);
    const r=available[0];all+=r.add;if(b.type.kind==='magnetic')nm+=r.add;if(b.type.kind==='current')nj+=r.add;states[i]=r;ds[i]=r.d;
    if(r.max>target*(1+1e-9))push({i,max:r.max});
  }
  const report=counts(geom,ds),min=states.reduce((x,s)=>Math.min(x,s.min),Infinity),max=states.reduce((x,s)=>Math.max(x,s.max),0),q=states.reduce((x,s)=>Math.min(x,s.q),1);
  const unmetBlocks=states.reduce((n,s,i)=>n+(s.max>target*(1+1e-9)?geom.blocks[i].images.length:0),0);
  return {ds,report:{...report,minEdge:min,maxEdge:max,minQuality:q,reserveBytes:reserve,totalBytes:report.matrixBytes+reserve,ramBytes:ram,targetEdge:target,adaptedTarget:Math.max(target,max),targetReached:unmetBlocks===0,unmetBlocks,blockedByQuality,blockedByRam}};
}
function materialRecord(m){let h,b;if(m.bh.length){h=m.bh.map(p=>p[1]);b=m.bh.map(p=>p[0]);if(h.length<2||h[0]!==0||b[0]!==0||h.some((v,i)=>i>0&&v<=h[i-1]))throw Error('Некорректная B(H): '+m.name);}
  else{h=[0,1000];b=h.map(v=>MU0*property(m,'Mu_x',1)*v);}
  return {tabl:[...h.map(x=>x/1000),...b.map((x,i)=>(x/MU0-h[i])/1000)],hip:0,comment:`FEMM ${m.name}: B(H) → M(H), кА/м`};}
export async function buildPlanarTask(geom,{lengthX,targetEdge,ramGiB,reserveGiB,allowOpenBoundary=false,tau64=defaults.conrab[1].TAU}={}){
  if(geom.issues.length)throw Error(geom.issues.join('\n'));
  if(!(Number.isFinite(lengthX)&&lengthX>geom.minLength))throw Error(`Для чистого 2D требуется L > ${geom.minLength.toFixed(6)} мм`);
  if(![targetEdge,ramGiB,reserveGiB].every(Number.isFinite)||targetEdge<=0||ramGiB<=0||reserveGiB<0||reserveGiB>=ramGiB)throw Error('Некорректный шаг ЭО или бюджет RAM');
  if(geom.input.requiresOpenBoundary&&!allowOpenBoundary)throw Error('Подтвердите различие внешней границы A=0 и открытой области CLARK');
  if(!Number.isFinite(tau64) || tau64<=0 || tau64>1)throw Error('TAU для Float64 должен быть больше нуля и не превышать 1.');
  const prepared=geom.discretization;
  if(prepared && (prepared.report.targetEdge!==targetEdge || prepared.report.ramBytes!==ramGiB*GIB || prepared.report.reserveBytes!==reserveGiB*GIB))
    throw Error('Шаг ЭО или бюджет RAM изменились. Перестройте структурированную сетку.');
  const {ds,report}=prepared??discretize(geom,targetEdge,ramGiB*GIB,reserveGiB*GIB),materials={},kvs=[],currents=[],mapping=[];
  const ordered=geom.blocks.map((b,i)=>({b,dp:[1,...ds[i]]})).sort((a,b)=>(a.b.type.kind==='current'?2:0)-(b.b.type.kind==='current'?2:0));
  const areas=new Map();
  for(const b of geom.physicalBlocks)areas.set(b.region,(areas.get(b.region)??0)+polygonArea(b.points));
  for(const {b,dp} of ordered){
    const vertices=extrudeSection(b.points,lengthX),n=dp[1]*dp[2],m=b.images.length;
    for(const im of b.images){
      const v=extrudeSection(im.points,lengthX);
      for(const doubleFloat of [false,true])if(!validateKvVerticesDetailed(v,{doubleFloat,dp}).valid)throw Error(`Штатный валидатор: область ${im.region+1}, ШГ ${b.index+1}`);
      for(const cell of subdivideSection(im.points,dp[1],dp[2]))if(!cell.valid||cell.minEdge<geom.minEdge*(1-1e-9)||sectionQuality(cell.points)<MIN_SECTION_QUALITY)throw Error(`Недопустимый дискрет образа в области ${im.region+1}`);
    }
    const t=b.type,targ=t.kind==='current'?2:0,key=t.kind==='magnetic'?`FEMM_${t.material.id}`:'';
    if(key&&!materials[key])materials[key]=materialRecord(t.material);
    const kv={...structuredClone(defaults.kv),name:`Обл. ${b.region+1}, ШГ ${b.index+1}`,geoType:0,geo:vertices.flat(),dr:[0,0,0],dp,targ,xapName:key,rv:0,take:t.machineGroup??true};
    Object.assign(kv.sym,b.sym);kvs.push(kv);
    const densities=b.images.map(im=>targ===2?(im.type.current===null?im.type.density:im.type.current/areas.get(im.region)):null);
    const offset=currents.length;
    // Native source indexing: ix,iy,iz,local,azimuth,periodic.
    // Both local and geometric azimuthal images keep independent J/M slots.
    if(targ===2)for(let k=0;k<n;k++)currents.push(...densities);
    for(const [i,im] of b.images.entries())mapping.push({kv:kvs.length,region:im.region+1,originalBlock:im.originalBlock+1,originalRegionBlock:im.originalIndex+1,label:im.type.label?.id,material:im.type.material?.name,
      area:polygonArea(im.points),dp,density:densities[i],local:im.local,azimuth:im.azimuth,angle:im.angle,angleDeg:im.angleDeg,
      firstJ:targ===2?offset+i+1:null,jStride:targ===2?m:null,jCount:targ===2?n:0});
  }
  if(mapping.length!==geom.physicalBlocks.length||currents.length!==report.NJ)throw Error('Native image/source layout mismatch');
  const sha=await sha256(geom.input.source);
  const audit={source:geom.input.filename,sha256TextUTF8:sha,sourceFormat:geom.input.ext,referenceAvailable:!!geom.input.model.solution,geometry:{KV:kvs.length,images:geom.physicalBlocks.length,regions:geom.partition.regions.map(r=>({id:r.id+1,area:r.area,polygonArea:r.polygonArea,blocks:r.blocks.length,method:r.method,methodDetail:r.methodDetail})),maxBoundaryError:geom.partition.maxBoundaryError,minQuality:geom.minQuality},symmetry:geom.symmetry,ram:report,lengthX,openBoundaryAccepted:allowOpenBoundary,limitations:[...(geom.constraints?[]:['Рабочие сечения и зазоры требуют отдельного контроля']),'ANS сохранён отдельно; Viewer-импорт эталона не реализован','Поиск вращательных образов после декомпозиции; геометрическая симметрия с независимыми J/M, полная знаковая симметрия не активируется автоматически','Нативная проверка каждой KV; полный Editor preflight и расчёт отдельно'],mapping};
  if(geom.layout){
    audit.geometry.layout=geom.layout;
    if(geom.partition.structuredTrials)audit.geometry.structuredTrials=geom.partition.structuredTrials;
  }
  if(geom.constraints) audit.geometry.constraints=geom.constraints;
  if(geom.machine)audit.geometry.machine=geom.machine;
  const tks=geom.machine?machineObservations(geom.machine,defaults.kv.sym):[];
  const conrab=structuredClone(defaults.conrab);
  conrab[1].TAU=tau64;
  const entries=geometryTaskEntries({
    general:{...defaults.general,useMED:false}, conrab, kvs, tks, materials,
    mhj:[{v:[...currents,...Array(2*currents.length).fill(0)]}],
    notes:'Процедурный импорт 2D-A. Проверьте и сохраните задание в Editor. Отчёт построения находится в DOCS/planar-import.json.',
    extra:[
      {name:'input3XX/'+TASK_PLANAR_MODE_FILE,data:''},
      {name:`DOCS/reference/source.${geom.input.ext}`,data:geom.input.source},
      {name:'DOCS/planar-import.json',data:JSON.stringify(audit,null,2)},
    ],
  });
  return {entries,audit,summary:`${kvs.length} KV / ${geom.physicalBlocks.length} образов · ${report.physicalEO} ЭО · ${(report.totalBytes/GIB).toFixed(3)} GiB (с резервом)${report.targetReached?"":` · целевой шаг не достигнут в ${report.unmetBlocks} образах ШГ, max ${report.maxEdge.toFixed(2)} мм`}`};
}
