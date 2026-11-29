import { parseFemm } from './femm.js';
import { parseDxf } from './dxf.js';
import { reconstructFaces, polygonArea, extrudeSection, subdivideSection } from './geometry.js';
import { certifyGraph, partitionModel } from './partition.js';
import { transverseQuality } from './qualityPartition.js';
import { discoverPlanarSymmetry, rotateSection } from './symmetry.js';
import { validateKvVerticesDetailed } from '../solver/geometryKv.js';
import { geometryTaskEntries } from '../geometryPreparation.js';
import defaults from '../geometryTaskDefaults.json' with {type:'json'};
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
  const symmetry=discoverPlanarSymmetry(model,graph,faces);
  return {source,filename,ext,model,faces,symmetry,requiresOpenBoundary:model.format==='FEMM'&&model.boundaries.length>0};
}
export function preparePlanarGeometry(input,{tolerance,selectedFaces,minEdge=1}={}){
  if(!(minEdge>0&&Number.isFinite(minEdge)))throw Error('Минимальное ребро должно быть положительным');
  const selected=input.model.format==='DXF'?selectedFaces:input.faces.filter(f=>!['air','hole'].includes(f.kind)).map(f=>f.id);
  if(!Array.isArray(selected)||!selected.length||selected.some(id=>!input.faces.some(f=>f.id===id)))throw Error('Выберите физические области');
  const symmetry=input.model.format==='DXF'?discoverPlanarSymmetry(input.model,reconstructFaces(input.model),input.faces,{selectedFaces:selected}):input.symmetry;
  // Unassigned CAD bodies must remain separately editable; only explicit FEMM
  // physical regions with identical material/target kind are compressed.
  const partition=partitionModel(input.model,{tolerance,selectedFaces:selected,minBlockEdge:minEdge,minQuality:MIN_SECTION_QUALITY,
    regionGroups:input.model.format==='FEMM'?symmetry.groups:[],
    sectorGroups:input.model.format==='FEMM'?symmetry.self.filter(s=>s.order>=3&&input.faces.find(f=>f.id===s.region)?.kind==='magnetic'):[]});
  const byId=new Map(input.faces.map(f=>[f.id,f])),byRegion=new Map(),skip=new Set();
  for(const g of partition.acceptedGroups){byRegion.set(g.representative,g);for(const i of g.images)if(i.region!==g.representative)skip.add(i.region);}
  const blocks=[],physicalBlocks=[];
  for(const r of partition.regions){
    if(skip.has(r.id))continue;
    const g=r.sectorOrbit??byRegion.get(r.id),sym=g?.sym??{ls:1,yl:0,as:1,ya:0,kya:0};
    for(const [index,raw] of (r.sectorOrbit?.representativeBlocks??r.blocks).entries()){
      const points=orderSection(raw),images=(g?.images??[{region:r.id,local:1,azimuth:1,angle:0,angleDeg:0}]).map(i=>({...i,
        points:i.angle?points.map(p=>rotateSection(p,i.angle)):points,type:byId.get(i.region)}));
      blocks.push({points,region:r.id,index,quality:sectionQuality(points),type:byId.get(r.id),images,sym});
      for(const im of images)physicalBlocks.push({...im,index,quality:sectionQuality(im.points)});
    }
  }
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
export async function buildPlanarTask(geom,{lengthX,targetEdge,ramGiB,reserveGiB,allowOpenBoundary=false}={}){
  if(geom.issues.length)throw Error(geom.issues.join('\n'));
  if(!(Number.isFinite(lengthX)&&lengthX>geom.minLength))throw Error(`Для чистого 2D требуется L > ${geom.minLength.toFixed(6)} мм`);
  if(![targetEdge,ramGiB,reserveGiB].every(Number.isFinite)||targetEdge<=0||ramGiB<=0||reserveGiB<0||reserveGiB>=ramGiB)throw Error('Некорректный шаг ЭО или бюджет RAM');
  if(geom.input.requiresOpenBoundary&&!allowOpenBoundary)throw Error('Подтвердите различие внешней границы A=0 и открытой области CLARK');
  const {ds,report}=discretize(geom,targetEdge,ramGiB*GIB,reserveGiB*GIB),materials={},kvs=[],currents=[],mapping=[];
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
    const kv={...structuredClone(defaults.kv),name:`Обл. ${b.region+1}, ШГ ${b.index+1}`,geoType:0,geo:vertices.flat(),dr:[0,0,0],dp,targ,xapName:key,rv:0,take:true};
    Object.assign(kv.sym,b.sym);kvs.push(kv);
    const densities=b.images.map(im=>targ===2?(im.type.current===null?im.type.density:im.type.current/areas.get(im.region)):null);
    const offset=currents.length;
    // Native source indexing: ix,iy,iz,local,azimuth,periodic.
    // Both local and geometric azimuthal images keep independent J/M slots.
    if(targ===2)for(let k=0;k<n;k++)currents.push(...densities);
    for(const [i,im] of b.images.entries())mapping.push({kv:kvs.length,region:im.region+1,label:im.type.label?.id,material:im.type.material?.name,
      area:polygonArea(im.points),dp,density:densities[i],local:im.local,azimuth:im.azimuth,angle:im.angle,angleDeg:im.angleDeg,
      firstJ:targ===2?offset+i+1:null,jStride:targ===2?m:null,jCount:targ===2?n:0});
  }
  if(mapping.length!==geom.physicalBlocks.length||currents.length!==report.NJ)throw Error('Native image/source layout mismatch');
  const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(geom.input.source))),v=>v.toString(16).padStart(2,'0')).join('');
  const audit={source:geom.input.filename,sha256TextUTF8:sha,sourceFormat:geom.input.ext,referenceAvailable:!!geom.input.model.solution,geometry:{KV:kvs.length,images:geom.physicalBlocks.length,regions:geom.partition.regions.map(r=>({id:r.id+1,area:r.area,polygonArea:r.polygonArea,blocks:r.blocks.length})),maxBoundaryError:geom.partition.maxBoundaryError,minQuality:geom.minQuality},symmetry:{...geom.symmetry,appliedGroups:geom.partition.acceptedGroups,rejectedGroups:geom.partition.rejectedGroups,appliedSectors:geom.partition.acceptedSectors,rejectedSectors:geom.partition.rejectedSectors,alignedCircleArcs:geom.partition.alignedCircleArcs},ram:report,lengthX,openBoundaryAccepted:allowOpenBoundary,limitations:['Рабочие сечения и зазоры требуют отдельного контроля','ANS сохранён отдельно; Viewer-импорт эталона не реализован','Внутреннее секторное построение ограничено узкими кольцевыми секторами Cn, n≥3; C2 и локальные мотивы связных областей не декомпозируются; полная знаковая симметрия не активируется автоматически','Нативная проверка каждой KV; полный Editor preflight и расчёт отдельно'],mapping};
  const entries=geometryTaskEntries({general:{...defaults.general,useMED:false},conrab:defaults.conrab,kvs,materials,mhj:[{v:[...currents,...Array(2*currents.length).fill(0)]}],notes:'Экспериментальный процедурный импорт 2D-A. Проверить и сохранить в Editor. DXF: материалы и возбуждение не назначены. FEMM: открытая область вместо конечной внешней границы. ANS — независимый эталон, не output3XX. См. DOCS/planar-import.json.',extra:[{name:`DOCS/reference/source.${geom.input.ext}`,data:geom.input.source},{name:'DOCS/planar-import.json',data:JSON.stringify(audit,null,2)}]});
  return {entries,audit,summary:`${kvs.length} KV / ${geom.physicalBlocks.length} образов · ${report.physicalEO} ЭО · ${(report.totalBytes/GIB).toFixed(3)} GiB (с резервом)${report.targetReached?"":` · целевой шаг не достигнут в ${report.unmetBlocks} образах ШГ, max ${report.maxEdge.toFixed(2)} мм`}`};
}
