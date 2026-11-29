// Strict reader for planar magnetostatic FEMM 4.0 FEM/ANS. No geometry export.
const UNIT={millimeters:1,centimeters:10,meters:1000,inches:25.4,mils:0.0254,micrometers:0.001};
const unquote=s=>s.trim().replace(/^"(.*)"$/,'$1');
const linesOf=s=>s.replace(/^\uFEFF/,'').split(/\r\n|\n|\r/);
const number=(s,label)=>{if(s===undefined||String(s).trim()===''||!Number.isFinite(Number(s)))throw Error('Invalid '+label);return Number(s);};
const count=(s,label)=>{const n=number(s,label);if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid count '+label);return n;};
const index=(s,n,label)=>{const i=count(s,label);if(i>=n)throw Error('Index outside '+label);return i;};
const row=(s,label,min)=>{if(!s||!s.trim())throw Error('Missing '+label);const a=s.trim().split(/\s+/).map(v=>number(v,label));if(a.length<min)throw Error('Short '+label);return a;};
function props(block){return Object.fromEntries([...block.matchAll(/^\s*<([^>]+)>\s*=\s*(.*?)\s*$/gm)].map(m=>[m[1],unquote(m[2])]));}
function blocks(text,tag){return [...text.matchAll(new RegExp(`<Begin${tag}>([\\s\\S]*?)<End${tag}>`,'g'))].map(m=>m[1]);}
export function parseFemm(source) {
  const lines=linesOf(source); const stop=lines.findIndex(l=>l.trim()==='[Solution]');
  const head=stop<0?lines:lines.slice(0,stop);const text=head.join('\n');
  const header=Object.fromEntries(head.flatMap(l=>{const m=l.match(/^\s*\[([^\]]+)\]\s*=\s*(.*?)\s*$/);return m?[[m[1],unquote(m[2])]]:[];}));
  if(number(header.Format,'Format')!==4||header.ProblemType!=='planar'||header.Coordinates!=='cartesian'||number(header.Frequency,'Frequency')!==0)throw Error('Only FEMM 4.0 planar cartesian DC');
  if(number(header.PrevType??0,'PrevType')!==0||header.PrevSoln)throw Error('Previous-solution formulation unsupported');
  const mm=UNIT[header.LengthUnits];if(!mm)throw Error('Unsupported FEMM length unit');
  const depth=number(header.Depth,'Depth')*mm;if(!(depth>0))throw Error('Depth must be positive');
  function table(tag,min){const n=count(header[tag],tag),i=head.findIndex(l=>new RegExp(`^\\s*\\[${tag}\\]\\s*=`).test(l));if(i<0||i+1+n>head.length)throw Error('Missing '+tag);return head.slice(i+1,i+1+n).map(l=>row(l,tag,min));}
  const pointRows=table('NumPoints',4),points=pointRows.map(p=>[p[0]*mm,p[1]*mm]);
  const segments=table('NumSegments',6),arcs=table('NumArcSegments',7);
  const edge=(r,sweep,kind)=>({a:index(r[0],points.length,'edge start'),b:index(r[1],points.length,'edge end'),sweep,kind,raw:r});
  const edges=[...segments.map(r=>edge(r,0,'line')),...arcs.map(r=>{if(!(r[2]>0&&r[2]<360))throw Error('Invalid FEMM arc angle');return edge(r,r[2]*Math.PI/180,'arc');})];
  const holes=table('NumHoles',3).map(r=>({point:[r[0]*mm,r[1]*mm],raw:r}));
  const labels=table('NumBlockLabels',8).map((r,id)=>({id,point:[r[0]*mm,r[1]*mm],material:r[2],circuit:r[4],direction:r[5],group:r[6],turns:r[7],flags:r[8]??0,raw:r}));
  const materials=blocks(text,'Block').map((block,id)=>{const p=props(block),n=count(p.BHPoints,'BHPoints');const m=block.match(/<BHPoints>[^\r\n]*\r?\n([\s\S]*)/);const rows=n?(m?.[1].trim().split(/\r?\n/).map(s=>row(s,'B(H)',2))??[]):[];if(rows.length!==n||rows.some(r=>r.length!==2))throw Error('Incorrect B(H) length');return {id:id+1,name:p.BlockName,properties:p,bh:rows};});
  const circuits=blocks(text,'Circuit').map((block,id)=>{const p=props(block);return {id:id+1,name:p.CircuitName,current:number(p.TotalAmps_re,'current'),imag:number(p.TotalAmps_im,'imaginary current'),type:number(p.CircuitType,'circuit type'),properties:p};});
  const boundaries=blocks(text,'Bdry').map((b,id)=>({id:id+1,properties:props(b)}));
  const pointProperties=blocks(text,'Point').map((b,id)=>({id:id+1,properties:props(b)}));
  for(const [tag,data] of [['BlockProps',materials],['CircuitProps',circuits],['BdryProps',boundaries],['PointProps',pointProperties]])if(count(header[tag],tag)!==data.length)throw Error('Incorrect '+tag);
  for(const l of labels){if(!Number.isInteger(l.material)||l.material<1||l.material>materials.length||!Number.isInteger(l.circuit)||l.circuit<0||l.circuit>circuits.length)throw Error('Unassigned or invalid label '+l.id);}
  const diagnostics=[];
  for(const c of circuits)if(c.imag!==0||c.type!==1)diagnostics.push(`Circuit ${c.name}: unsupported for automatic physics transfer`);
  for(const m of materials){const p=m.properties;if(['H_c','J_re','J_im','Sigma','Phi_h','Phi_hx','Phi_hy','LamType'].some(k=>Number(p[k]??0)!==0)||Number(p.Mu_x)!==Number(p.Mu_y)||Number(p.LamFill??1)!==1)diagnostics.push(`Material ${m.name}: transfer requires additional rules`);}
  if(boundaries.length||pointProperties.length)diagnostics.push('External/point boundary conditions retained; equivalence to open CLARK domain not certified');
  const model={format:'FEMM',unit:'mm',sourceUnit:header.LengthUnits,header,depth,points,edges,pointRows,holes,labels,materials,circuits,boundaries,pointProperties,diagnostics};
  if(stop<0)return model;
  let cursor=stop+1;
  const nn=count(lines[cursor++],'ANS nodes');if(!nn||cursor+nn>lines.length)throw Error('Truncated ANS nodes');
  const nodes=lines.slice(cursor,cursor+nn).map(l=>row(l,'ANS node',3));cursor+=nn;
  const nt=count(lines[cursor++],'ANS elements');if(!nt||cursor+nt>lines.length)throw Error('Truncated ANS elements');
  const elements=lines.slice(cursor,cursor+nt).map(l=>row(l,'ANS element',4));cursor+=nt;
  const B=new Float64Array(nt*2),area=new Float64Array(nt),labelAreas=new Float64Array(labels.length);
  for(let e=0;e<nt;e++){
    const [i,j,k,label]=elements[e];for(const v of [i,j,k])index(v,nn,'ANS node');index(label,labels.length,'ANS label');
    const p=nodes[i],q=nodes[j],r=nodes[k],u=[q[0]-p[0],q[1]-p[1]],v=[r[0]-p[0],r[1]-p[1]],det=u[0]*v[1]-u[1]*v[0];
    if(!(det>0))throw Error('Nonpositive ANS triangle '+e);
    const d1=q[2]-p[2],d2=r[2]-p[2],scale=1000/mm;
    B[2*e]=(u[0]*d2-v[0]*d1)/det*scale;
    B[2*e+1]=-(d1*v[1]-d2*u[1])/det*scale;
    area[e]=det*mm*mm/2;labelAreas[label]+=area[e];
  }
  return {...model,solution:{nodes:nodes.map(p=>[p[0]*mm,p[1]*mm,...p.slice(2)]),elements,B,area,labelAreas,rawTail:lines.slice(cursor)}};
}
