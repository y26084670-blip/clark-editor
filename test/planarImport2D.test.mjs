import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseFemm} from '../src/services/planarImport2D/femm.js';
import {parseDxf} from '../src/services/planarImport2D/dxf.js';
import {reconstructFaces,edgeArea,equalAreaCircle,equalAreaAnnulus,extrudeSection,convexSection,subdivideSection} from '../src/services/planarImport2D/geometry.js';
const near=(a,b,tol=1e-10)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);
const minimal=`[Format] = 4.0
[Frequency] = 0
[Depth] = 20
[LengthUnits] = millimeters
[ProblemType] = planar
[Coordinates] = cartesian
[PointProps] = 0
[BdryProps] = 0
[BlockProps] = 1
<BeginBlock>
<BlockName> = "Air"
<Mu_x> = 1
<Mu_y> = 1
<BHPoints> = 0
<EndBlock>
[CircuitProps] = 0
[NumPoints] = 3
0 0 0 0
2 0 0 0
0 2 0 0
[NumSegments] = 3
0 1 -1 0 0 0
1 2 -1 0 0 0
2 0 -1 0 0 0
[NumArcSegments] = 0
[NumHoles] = 0
[NumBlockLabels] = 1
0.5 0.5 1 0 0 0 0 1 0
`;
const answer=minimal+'[Solution]\n3\n0 0 0 -1\n2 0 0.004 -1\n0 2 0.006 -1\n1\n0 1 2 0 -1 -1 -1 0\n';
const dxf=(entities,unit=4)=>['0','SECTION','2','HEADER','9','$INSUNITS','70',String(unit),'0','ENDSEC','0','SECTION','2','ENTITIES',...entities.map(String),'0','ENDSEC','0','EOF',''].join('\n');
const circle=(r)=>[0,'CIRCLE',8,'geometry',10,0,20,0,40,r];
test('FEM: analytic triangle area and metadata',()=>{let m=parseFemm(minimal);assert.equal(m.solution,undefined);assert.equal(m.depth,20);let f=reconstructFaces(m);assert.equal(f.faces.length,1);near(f.faceAt([.5,.5]).area,2);assert.throws(()=>f.faceAt([0,0]),/boundary/);});
test('ANS: unsmoothed field, area and orientation',()=>{let m=parseFemm(answer);near(m.solution.B[0],3);near(m.solution.B[1],-2);near(m.solution.labelAreas[0],2);assert.throws(()=>parseFemm(answer.replace('0 1 2 0 -1','0 2 1 0 -1')),/Nonpositive/);});
test('reject nonplanar, AC and invalid units',()=>{for(const t of [minimal.replace('planar','axisymmetric'),minimal.replace('Frequency] = 0','Frequency] = 50'),minimal.replace('millimeters','unknown')])assert.throws(()=>parseFemm(t));});
test('analytic areas and equal-area offsets',()=>{near(edgeArea([1,0],[-1,0],Math.PI),Math.PI/2);let r=equalAreaCircle(100,Math.PI/6);near(r.h*r.h*Math.tan(Math.PI/12),r.area,1e-9);let a=equalAreaAnnulus(90,100,Math.PI/6);near(a.thickness,10);near(a.area,Math.PI/12*(100**2-90**2));assert.throws(()=>equalAreaAnnulus(.0001,100,Math.PI/2));});
test('DXF nested circles: separate faces and exact holes',()=>{let m=parseDxf(dxf([...circle(10),...circle(4)]));let f=reconstructFaces(m);assert.equal(f.faces.length,2);near(f.faceAt([0,0]).area,Math.PI*16);near(f.faceAt([7,0]).area,Math.PI*84);assert.throws(()=>f.faceAt([4,0]),/boundary/);});
test('DXF closed polyline with a bulge',()=>{let m=parseDxf(dxf([0,'LWPOLYLINE',90,2,70,1,10,1,20,0,42,1,10,-1,20,0,42,1]));let f=reconstructFaces(m);near(f.faceAt([0,0]).area,Math.PI);});
test('DXF undefined units and unsupported entities are rejected',()=>{assert.throws(()=>parseDxf(dxf(circle(1),0)),/units unknown/);assert.throws(()=>parseDxf(dxf([0,'SPLINE'])),/Unsupported/);assert.throws(()=>reconstructFaces(parseDxf(dxf([0,'LINE',10,0,20,0,11,1,21,0]))),/Open/);});
test('convex extrusions, collapsed edge and centers',()=>{const t=[[0,0],[4,0],[.5,4]],q=[[0,0],[4,0],[.5,.5],[0,4]];assert.equal(convexSection(q),false);assert.throws(()=>extrudeSection(q,20));const v=extrudeSection(t,20);assert.deepEqual(v[4],v[6]);assert.deepEqual(v[5],v[7]);const cells=subdivideSection(t,4,4);assert.equal(cells.length,16);assert.ok(cells.every(c=>c.valid&&c.minEdge>0));near(cells.reduce((s,c)=>s+c.area,0),8);});
