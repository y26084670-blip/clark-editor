import { parseFemm } from './femm.js';
import { parseDxf } from './dxf.js';
import { reconstructFaces, polygonArea, extrudeSection, subdivideSection } from './geometry.js';
import { certifyGraph, partitionModel } from './partition.js';
import { validateKvVerticesDetailed } from '../solver/geometryKv.js';
import { geometryTaskEntries } from '../geometryPreparation.js';
import defaults from '../geometryTaskDefaults.json' with {type:'json'};
const MU0=4*Math.PI*1e-7, GIB=2**30, MAX_EO=200000;
// A provisional transverse quality threshold, deliberately not the 3D slenderness.
export const MIN_SECTION_QUALITY=0.05;
const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
export const sectionQuality=p=>4*Math.sqrt(3)*Math.abs(polygonArea(p))/p.reduce((s,v,i)=>s+length(v,p[(i+1)%p.length]),0)**2;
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
export function preparePlanarGeometry(input,{tolerance,selectedFaces,minEdge=1}={}){
  if(!(minEdge>0&&Number.isFinite(minEdge)))throw Error('Минимальное ребро должно быть положительным');
  const selected=input.model.format==='DXF'?selectedFaces:input.faces.filter(f=>!['air','hole'].includes(f.kind)).map(f=>f.id);
  if(!Array.isArray(selected)||!selected.length||selected.some(id=>!input.faces.some(f=>f.id===id)))throw Error('Выберите физические области');
  const partition=partitionModel(input.model,{tolerance,selectedFaces:selected});
  const blocks=partition.regions.flatMap(r=>r.blocks.map((points,index)=>({points,region:r.id,index,quality:sectionQuality(points),type:input.faces.find(f=>f.id===r.id)})));
  const vertices=blocks.flatMap(b=>b.points),lo=[0,1].map(k=>vertices.reduce((v,p)=>Math.min(v,p[k]),Infinity)),hi=[0,1].map(k=>vertices.reduce((v,p)=>Math.max(v,p[k]),-Infinity));
  const lowQuality=blocks.filter(b=>b.quality<MIN_SECTION_QUALITY).length;
  const small=blocks.filter(b=>b.points.some((p,i)=>length(p,b.points[(i+1)%b.points.length])<minEdge*(1-1e-9))).length;
  const issues=[];if(lowQuality)issues.push(`${lowQuality} из ${blocks.length} ШГ не проходят пробный порог качества сечения ${MIN_SECTION_QUALITY}. Нужна другая декомпозиция.`);
  if(small)issues.push(`${small} ШГ имеют ребро меньше ${minEdge} мм.`);
  // Area/graph checks are necessary but not a full physical equivalence proof.
  return {input,partition,blocks,minEdge,lowQuality,small,issues,lo,hi,minLength:2*Math.max(...hi.map((x,i)=>x-lo[i])),minQuality:blocks.reduce((q,b)=>Math.min(q,b.quality),Infinity)};
}
function counts(geom,ds){let nj=0,nm=0,all=0;for(let i=0;i<ds.length;i++){const n=ds[i][0]*ds[i][1];all+=n;if(geom.blocks[i].type.kind==='magnetic')nm+=n;else if(geom.blocks[i].type.kind==='current')nj+=n;}
  const draft=geom.input.model.format==='DXF',rows=draft?3*all:2*nm,cols=draft?3*all:2*nm+nj;
  return {physicalEO:all,independentEO:all,nM:nm,nJ:0,NM:nm,NJ:nj,scenario:draft,rows,cols,matrixBytes:4*rows*cols};}
function discretize(geom,target,ram,reserve){
  const pair=(p,h)=>{const [a,b,c,d=c]=p;return [Math.max(1,Math.ceil(Math.max(length(a,b),length(d,c))/h)),Math.max(1,Math.ceil(Math.max(length(a,d),length(b,c))/h))];};
  const fits=c=>c.physicalEO<=MAX_EO&&c.matrixBytes+reserve<=ram;
  const base=geom.blocks.map(()=>[1,1]);if(!fits(counts(geom,base)))throw Error('RAM недостаточно даже при dp=1×1×1');
  let ds,report,h=target;
  for(let n=0;n<80;n++){ds=geom.blocks.map(b=>pair(b.points,h));report=counts(geom,ds);if(fits(report))break;h*=1.25;}
  if(!fits(report))throw Error('Не удалось подобрать разбиение по RAM');
  let min=Infinity,largest=0,quality=1;
  ds=ds.map((d,i)=>{const b=geom.blocks[i];let cells;
    for(;;){cells=subdivideSection(b.points,...d);if(cells.every(c=>c.valid&&c.minEdge>=geom.minEdge*(1-1e-9)&&sectionQuality(c.points)>=MIN_SECTION_QUALITY))break;
      if(d[0]===1&&d[1]===1)throw Error('Недопустимый ЭО в области '+(b.region+1));const k=d[0]>=d[1]&&d[0]>1?0:1;d[k]=Math.max(1,Math.floor(d[k]*.8));}
    for(const c of cells){min=Math.min(min,c.minEdge);quality=Math.min(quality,sectionQuality(c.points));for(let j=0;j<c.points.length;j++)largest=Math.max(largest,length(c.points[j],c.points[(j+1)%c.points.length]));}return d;});
  return {ds,report:{...counts(geom,ds),minEdge:min,maxEdge:largest,minQuality:quality,reserveBytes:reserve,totalBytes:counts(geom,ds).matrixBytes+reserve,ramBytes:ram,targetEdge:target,adaptedTarget:h}};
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
  const areas=new Map(geom.partition.regions.map(r=>[r.id,r.polygonArea]));
  for(const {b,dp} of ordered){const vertices=extrudeSection(b.points,lengthX);for(const doubleFloat of [false,true])if(!validateKvVerticesDetailed(vertices,{doubleFloat,dp}).valid)throw Error(`Штатный валидатор: область ${b.region+1}, ШГ ${b.index+1}`);
    const t=b.type,targ=t.kind==='current'?2:0,key=t.kind==='magnetic'?`FEMM_${t.material.id}`:'';if(key&&!materials[key])materials[key]=materialRecord(t.material);
    kvs.push({...structuredClone(defaults.kv),name:`Обл. ${b.region+1}, ШГ ${b.index+1}`,geoType:0,geo:vertices.flat(),dr:[0,0,0],dp,targ,xapName:key,rv:0,take:true});
    const density=targ===2?(t.current===null?t.density:t.current/areas.get(b.region)):null;
    if(density!==null)for(let k=0;k<dp[1]*dp[2];k++)currents.push(density);
    mapping.push({kv:kvs.length,region:b.region+1,label:t.label?.id,material:t.material?.name,area:polygonArea(b.points),dp,density});
  }
  const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(geom.input.source))),v=>v.toString(16).padStart(2,'0')).join('');
  const audit={source:geom.input.filename,sha256TextUTF8:sha,sourceFormat:geom.input.ext,referenceAvailable:!!geom.input.model.solution,geometry:{KV:kvs.length,images:kvs.length,regions:geom.partition.regions.map(r=>({id:r.id+1,area:r.area,polygonArea:r.polygonArea,blocks:r.blocks.length})),maxBoundaryError:geom.partition.maxBoundaryError,minQuality:geom.minQuality},ram:report,lengthX,openBoundaryAccepted:allowOpenBoundary,limitations:['Рабочие сечения и зазоры требуют отдельного контроля','ANS сохранён отдельно; Viewer-импорт эталона не реализован','Симметрии не сжимаются','Нативная проверка каждой KV; полный Editor preflight и расчёт отдельно'],mapping};
  const entries=geometryTaskEntries({general:{...defaults.general,useMED:false},conrab:defaults.conrab,kvs,materials,mhj:[{v:[...currents,...Array(2*currents.length).fill(0)]}],notes:'Экспериментальный процедурный импорт 2D-A. Проверить и сохранить в Editor. DXF: материалы и возбуждение не назначены. FEMM: открытая область вместо конечной внешней границы. ANS — независимый эталон, не output3XX. См. DOCS/planar-import.json.',extra:[{name:`DOCS/reference/source.${geom.input.ext}`,data:geom.input.source},{name:'DOCS/planar-import.json',data:JSON.stringify(audit,null,2)}]});
  return {entries,audit,summary:`${kvs.length} ШГ · ${report.physicalEO} ЭО · ${(report.totalBytes/GIB).toFixed(3)} GiB (с резервом)`};
}
