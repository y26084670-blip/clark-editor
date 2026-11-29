// Limited ASCII DXF adapter: LINE, ARC, CIRCLE, LWPOLYLINE.
// Only XY plane, default extrusion, no widths, inserts, splines or implicit units.
const U={1:25.4,2:304.8,4:1,5:10,6:1000,9:0.0254,13:0.001};
const num=(s,label)=>{if(s===undefined||s.trim()===''||!Number.isFinite(Number(s)))throw Error('Invalid DXF '+label);return Number(s);};
export function parseDxf(source,{unitMm,tol=1e-8}={}){
  const ls=source.replace(/^\uFEFF/,'').split(/\r\n|\n|\r/);while(ls.at(-1)==='')ls.pop();if(ls.length%2)throw Error('Truncated DXF group pair');
  const pairs=[];for(let i=0;i<ls.length;i+=2){const g=num(ls[i],'group code');if(!Number.isInteger(g))throw Error('Invalid group code');pairs.push([g,ls[i+1].trim()]);}
  let section='',entity=null,declared,entities=[];
  for(let i=0;i<pairs.length;i++){
    const [g,v]=pairs[i];if(g===0&&v==='SECTION'){section=pairs[++i]?.[1];entity=null;continue;}if(g===0&&v==='ENDSEC'){section='';entity=null;continue;}
    if(section==='HEADER'&&g===9&&v==='$INSUNITS'){declared=num(pairs[++i]?.[1],'INSUNITS');continue;}
    if(section==='ENTITIES'){if(g===0){entity={type:v,pairs:[]};entities.push(entity);}else if(entity)entity.pairs.push([g,v]);}
  }
  if(unitMm!==undefined&&(!(unitMm>0)||!Number.isFinite(unitMm)))throw Error('Invalid explicit unit');
  const mm=unitMm??U[declared];if(!(mm>0))throw Error('DXF units unknown; specify unitMm');
  if(!Number.isFinite(tol)||tol<=0)throw Error('Invalid DXF weld tolerance');
  const points=[],edges=[];
  function vertex(p){const ids=points.flatMap((q,i)=>Math.hypot(q[0]-p[0],q[1]-p[1])<=tol?[i]:[]);if(ids.length>1)throw Error('Ambiguous DXF vertex join');if(ids.length)return ids[0];points.push(p);return points.length-1;}
  function edge(a,b,sweep,entity){const i=vertex(a),j=vertex(b);if(i===j)throw Error('Collapsed DXF edge');edges.push({a:i,b:j,sweep,kind:sweep?'arc':'line',source:entity});}
  for(const [id,e] of entities.entries()){
    const value=(g,def)=>e.pairs.find(x=>x[0]===g)?.[1]??def;
    const v=(g,def)=>num(value(g,def),g);
    for(const [g,val] of e.pairs)if([30,31,38,39,40,41,43].includes(g)&&((g===40&&['ARC','CIRCLE'].includes(e.type))===false)&&num(val,g)!==0)throw Error('Nonplanar or wide DXF entity '+id);
    if(v(210,'0')!==0||v(220,'0')!==0||v(230,'1')!==1)throw Error('Non-default DXF extrusion');
    const layer=value(8,'0'),src={id,type:e.type,layer};
    const point=(gx,gy)=>[v(gx)*mm,v(gy)*mm];
    if(e.type==='LINE')edge(point(10,20),point(11,21),0,src);
    else if(e.type==='ARC'||e.type==='CIRCLE'){
      const c=point(10,20),r=v(40)*mm;if(!(r>tol))throw Error('Invalid DXF radius');
      const a=e.type==='CIRCLE'?0:v(50)*Math.PI/180;
      const sweep=e.type==='CIRCLE'?2*Math.PI:((v(51)*Math.PI/180-a)%(2*Math.PI)+2*Math.PI)%(2*Math.PI);
      if(!(sweep>1e-14))throw Error('Empty DXF arc');
      const n=e.type==='CIRCLE'?4:Math.max(1,Math.ceil(sweep/Math.PI));
      const at=t=>[c[0]+r*Math.cos(t),c[1]+r*Math.sin(t)];
      for(let j=0;j<n;j++)edge(at(a+sweep*j/n),at(a+sweep*(j+1)/n),sweep/n,src);
    }else if(e.type==='LWPOLYLINE'){
      const vs=[];let p;
      for(const [g,s] of e.pairs){if(g===10){p={x:num(s,g)*mm,y:undefined,bulge:0};vs.push(p);}else if(g===20&&p)p.y=num(s,g)*mm;else if(g===42&&p)p.bulge=num(s,g);}
      if(vs.length!==v(90)||vs.length<2||vs.some(p=>!Number.isFinite(p.y)))throw Error('Invalid LWPOLYLINE vertices');
      const closed=(v(70,'0')&1)!==0;
      for(let j=0;j<vs.length-(closed?0:1);j++){const a=vs[j],b=vs[(j+1)%vs.length];edge([a.x,a.y],[b.x,b.y],4*Math.atan(a.bulge),src);}
    }else throw Error('Unsupported DXF entity '+e.type);
  }
  if(!edges.length)throw Error('DXF contains no supported geometry');
  return {format:'DXF',unit:'mm',unitMm:mm,points,edges,labels:[],materials:[],circuits:[],diagnostics:['No physical properties assigned; contour intersection certification and material identification required']};
}
