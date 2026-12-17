import test from 'node:test';
import assert from 'node:assert/strict';
import {vegetation} from '../web/core/vegetation.mjs';
import {treePoints} from '../web/core/wind.mjs';
import {surface} from '../web/core/terrain.mjs';
import {buildTerrain} from '../web/core/pads.mjs';
import {prepare} from '../web/render.mjs';

const config={forestVersion:1},beam={kind:'beam'};
function grid(){
  const nx=31,ny=23;
  return prepare({nx,ny,stepX:28,stepY:30,mask:new Uint8Array(nx*ny).fill(1),
    heights:new Float64Array(nx*ny).fill(2400)});
}
const g=grid(),forest=vegetation(g,config),{trees,collision}=forest;
// Use a real isolated instance. None of the clearance tests substitutes a mock tree.
const tree=trees.find(p=>p.crownBase>2&&p.radius>1.8&&
  trees.every(q=>q===p||Math.hypot(q.x-p.x,q.y-p.y)>14));
const at=(x,y,h=1)=>({x:tree.x+x,y:tree.y+y,z:tree.z+h});
const top=tree.height,mid=(top+tree.crownBase)/2;

test('v1 forest is reproducible and independent of wind, layer visibility and collision switch',()=>{
  assert.ok(trees.length>100);
  assert.deepEqual(new Set(trees.map(t=>t.kind)),new Set(['fir','pine','broadleaf']));
  assert.deepEqual(vegetation(grid(),{...config,forestSeed:73,forestDensity:1,seed:999,
    forestCollision:false,trees:false}).trees,trees);
  assert.equal(vegetation(g,{...config,seed:11}),forest);
  assert.notDeepEqual(vegetation(grid(),{...config,forestSeed:74}).trees,trees);
  const thin=vegetation(grid(),{...config,forestDensity:.5}).trees;
  const dense=vegetation(grid(),{...config,forestDensity:2}).trees;
  assert.ok(thin.length<trees.length&&trees.length<dense.length);
  const keep=new Set(thin.map(t=>t.x));
  assert.deepEqual(dense.filter(t=>keep.has(t.x)),thin);
  for(const p of trees){
    assert.equal(p.z,surface(g,p.x,p.y).z);
    assert.ok(p.shade>=0&&p.shade<=1&&p.radius>p.trunkRadius&&p.trunkRadius>0);
    assert.ok(p.crownBase>0&&p.crownBase<p.height);
  }
  const empty=vegetation(grid(),{...config,forestDensity:0});
  assert.deepEqual(empty.trees,[]);assert.equal(empty.collision({drone:tree}), '');
  for(const bad of [{forestSeed:1.2},{forestDensity:-1},{forestDensity:NaN},{forestVersion:2}])
    assert.throws(()=>vegetation(grid(),{...config,...bad}),RangeError);
});

test('platforms, transitions and masked cells remove only local candidates',()=>{
  const base=grid();base.mask[3*base.nx+5]=0;
  const task=buildTerrain(base,[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const remaining=vegetation(task,config).trees;
  assert.ok(remaining.length<trees.length);
  assert.deepEqual(remaining,trees.filter(p=>surface(task,p.x,p.y)&&task.pads.every(t=>
    Math.max(Math.abs(p.x-t.x),Math.abs(p.y-t.y))>t.size/2+t.transition+p.radius)));
});

test('unversioned archives keep the original decorative tree locations',()=>{
  const old=vegetation(grid(),{seed:42});
  assert.deepEqual(old.trees.map(({x,y,z,height})=>({x,y,z,height})),treePoints(g,{seed:42,spacing:38}));
  assert.equal(old.collision({drone:old.trees[0]},{forestCollision:true}),'');
});

test('aircraft snapshot footprint, profile id and attitude control body clearance',()=>{
  const drone=at(1.6,0),profile={aircraft:{footprint:[4,.8]},forestCollision:false};
  assert.match(collision({drone},profile),/机体.*树干/);
  assert.equal(collision({drone,yaw:Math.PI/2},profile),'');
  assert.equal(collision({drone,droneQ:[0,0,Math.SQRT1_2,Math.SQRT1_2]},profile),'');
  assert.match(collision({drone:at(.95,0)}),/机体/);
  assert.equal(collision({drone:at(.95,0)},{aircraft:'quad35'}),'');
  assert.match(collision({drone:at(tree.radius+.8,0,mid)}),/机体.*树冠/);
  assert.equal(collision({drone:at(0,0,top+.45)}),'');
});

test('rotating or pitching a beam changes contact, including slab caps and enclosed trunk',()=>{
  const cargo=at(1.85,0);
  assert.equal(collision({cargo}),'');
  assert.match(collision({cargo},beam),/载荷.*树干/);
  assert.equal(collision({cargo,cargoQ:[0,0,Math.SQRT1_2,Math.SQRT1_2]},beam),'');
  assert.match(collision({cargo:at(0,0,top+1.9),cargoQ:[0,Math.SQRT1_2,0,Math.SQRT1_2]},beam),/载荷.*树冠/);
  assert.equal(collision({cargo:at(0,0,top+2.01),cargoQ:[0,Math.SQRT1_2,0,Math.SQRT1_2]},beam),'');
  assert.match(collision({cargo:at(0,0),attached:false}),/载荷/);
});

test('whole rope segments, slack bends, diameter and disconnected spans',()=>{
  const a=at(-4,0),b=at(4,0),nodes=[a,b];
  assert.match(collision({nodes}),/主索.*树干/);
  assert.match(collision({drone:a,hook:b}),/主索/);
  assert.equal(collision({nodes,breakIndex:0}),'');
  assert.equal(collision({nodes,attached:false}),'');
  assert.equal(collision({drone:a,hook:b,nodes:[a,at(0,3),b]}),'');
  const grazing=[at(-4,tree.trunkRadius+.01),at(4,tree.trunkRadius+.01)];
  assert.equal(collision({nodes:grazing}),'');
  assert.match(collision({nodes:grazing},{diameter:.024}),/主索/);
  assert.match(collision({nodes:[at(0,0,top+3),at(0,0,mid)]}),/主索.*树冠/);
  assert.equal(collision({nodes:[at(-4,0,top+1),at(4,0,top+.1)]}),'');
  assert.equal(collision({nodes:[at(0,0,top+3),at(8,0,top-1)]}),'');
});

test('actual bridle nodes override legacy straight slings, including broken and released branches',()=>{
  const nodes=[at(-4,3),at(-4,0),at(4,0),at(4,3)];
  const frame={branches:[{nodes:[at(-4,3),at(4,3)]},{nodes,broken:false}]};
  assert.match(collision(frame,beam),/吊带.*树干/);
  assert.equal(collision({...frame,attached:false},beam),'');
  const old={cargo:at(-4,0),hook:at(4,0)};
  assert.match(collision(old,beam),/吊带/);
  assert.equal(collision({...old,branches:[{nodes,broken:true}]},beam),'');
  assert.equal(collision({...old,branches:[]},beam),'');
});
