import test from 'node:test';
import assert from 'node:assert/strict';
import {point} from '../web/scene-camera.mjs';
import {raster,rgb} from '../web/scene-raster.mjs';
import {clearance,projectedPath,ropePath} from '../web/scene-paths.mjs';
import {vehicles} from '../web/scene-models.mjs';
import {prepare} from '../web/render.mjs';
import {createScene} from '../web/scene.mjs';

const cam={eye:point(0,0,0),right:point(1,0,0),up:point(0,0,1),forward:point(0,1,0),focal:100,mode:'fpv'};
const ctx={createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(image){this.image=image;}};
const world=(x,y,d=10)=>point((x-64)*d/100,d,(64-y)*d/100);
const at=(x,y)=>128*y+x;
const ink=rgb(90,240,250),rim=rgb(16,54,76);
function view(){const r=raster(ctx,128,128);r.begin(cam);return r;}
const flat=()=>prepare({n:9,step:10,mask:Array(81).fill(1),heights:Array(81).fill(-10)});
const safe=()=>true;

test('subpixel coverage is continuous and dense joins match a single outlined segment',()=>{
  const r=view(),a=world(10,40.5),b=world(110,40.5),sky=r.pixels[at(60,41)];
  r.line(a,b,ink,1.9,0,rim);
  const edge=r.pixels[at(60,41)];
  assert.equal(r.pixels[at(60,40)],ink>>>0);
  assert.ok(![sky,ink>>>0,rim>>>0].includes(edge));
  assert.equal(r.pixels[at(60,42)],r.pixels[at(0,42)]);
  const expected=r.pixels.slice();r.begin(cam);
  const path=Array.from({length:401},(_,i)=>world(10+i*.25,40.5));
  r.stroke(projectedPath(r,path),ink,1.9,rim);
  assert.deepEqual(r.pixels,expected);
  r.begin(cam);r.line(world(15,35.25),world(115,60.25),ink,1);
  const colors=new Set(r.pixels.filter((_,i)=>r.depth[i]>0));
  assert.ok(colors.size>3);
});

test('arrow head tapers past the shaft, honours depth and clips the near plane',()=>{
  const r=view(),a=world(12,64.5),b=world(108,64.5);
  r.arrow(a,b,ink,4);
  const span=x=>Array.from({length:128},(_,y)=>r.depth[at(x,y)]).filter(Boolean).length;
  assert.ok(span(94)>span(40));assert.ok(span(107)<span(40));assert.equal(span(110),0);
  assert.ok(r.depth[at(91,64)]>0);
  assert.ok(r.pixels.some((p,i)=>r.depth[i]>0&&p!==(ink>>>0)));
  r.begin(cam);
  r.tri(world(-200,200,5),world(320,200,5),world(64,-200,5),rim);
  const before=r.pixels.slice();r.arrow(a,b,ink,4);
  r.stroke(projectedPath(r,[a,b]),ink,2,rim);assert.deepEqual(r.pixels,before);
  r.begin(cam);r.arrow(a,point(.01,-1,0),ink,2);
  assert.ok(r.depth.some(q=>q>0));assert.ok(r.depth.every(q=>q>=0&&q<=12.50001));
  r.begin(cam);r.arrow(a,a,ink);assert.ok(r.depth.every(q=>q===0));
});

test('centripetal spline interpolates knots and rounds ground contact without entering terrain',()=>{
  const r=view(), nodes=[world(16,60),world(64,24),world(112,60)];
  const curved=ropePath(nodes,r,safe);
  assert.ok(curved.length>3);
  assert.ok(nodes.every(p=>curved.includes(p)));
  assert.deepEqual(ropePath(nodes,r,safe,true),nodes);
  const grid=flat();grid.heights.fill(0);
  const resting=[point(-4,6,1),point(-2,7,.004),point(0,10,.004),point(2,13,.004),point(4,14,1)];
  const smoothed=ropePath(resting,r,clearance(grid,{},{}));
  assert.ok(smoothed.length>resting.length);
  assert.ok(smoothed.every(p=>p.z>=.004));
  for(const p of resting)assert.ok(smoothed.includes(p));
});

test('contact flags do not switch the entire sling back to straight lines',()=>{
  const r=view(),nodes=[world(16,60),world(64,24),world(112,60)];
  function draw(extra){
    r.begin(cam);vehicles(r,cam,{drone:nodes[0],nodes,...extra},{},{},safe);return r.pixels.slice();
  }
  const curved=draw({taut:false});
  for(const kind of ['ground','cargo','self','sliding'])assert.deepEqual(draw({contactState:{[kind]:true}}),curved);
});

test('zero-based main cuts leave both ends, with no ordinary yellow node markers',()=>{
  const r=view(),nodes=[16,48,80,112].map(x=>world(x,60.5)),frame={drone:nodes[0],nodes};
  function draw(breakIndex,debugNodes){r.begin(cam);vehicles(r,cam,{...frame,breakIndex},{},{debugNodes},safe);}
  draw(-1,false);const base=r.pixels.slice();draw(-1);assert.deepEqual(r.pixels,base);
  assert.ok(!base.includes(rgb(255,182,45)>>>0));
  draw(-1,true);assert.equal(r.pixels[at(48,60)],rgb(255,182,45)>>>0);
  draw(1,true);assert.equal(r.pixels[at(48,60)],rgb(255,182,45)>>>0);
  for(let cut=0;cut<3;cut++){
    draw(cut,false);
    for(let i=0;i<3;i++)assert.equal(r.depth[at(32+i*32,60)]>0,cut!==i);
  }
});

test('explicit beam slings replace legacy lines, broken branches stay absent',()=>{
  const r=view(),frame={drone:world(64,10),cargo:world(64,94),hook:world(64,45),attached:true};
  const branches=[{nodes:[world(15,40),world(15,80)],broken:false},{nodes:[world(110,40),world(110,80)],broken:true}];
  const draw=f=>{r.begin(cam);vehicles(r,cam,f,{kind:'beam'},{},safe);return r.pixels.slice();};
  const old=draw(frame),none=draw({...frame,branches:[]});assert.notDeepEqual(old,none);
  const copy=structuredClone(branches);draw({...frame,branches});
  assert.ok(r.depth[at(15,60)]>0);assert.equal(r.depth[at(110,60)],0);
  assert.deepEqual(branches,copy);
  assert.deepEqual(draw({...frame,branches:branches.map(b=>({...b,broken:true}))}),none);
  draw({...frame,branches,attached:false});assert.equal(r.depth[at(15,60)],0);
});

test('screen simplification keeps turns, depth peaks, pinned samples and block endpoints',()=>{
  const r=view(),raw=Array.from({length:18000},(_,i)=>world(10+100*i/17999,60));
  const path=projectedPath(r,raw,100,safe).filter(Boolean);
  assert.ok(path.length<150);assert.equal(path[0].x,10);assert.equal(path.at(-1).x,110);
  const a=world(10,60),b=world(110,60);
  for(const p of [world(60,20),world(60,60,30),{...world(60,60),keep:true},world(120,60)]){
    assert.equal(projectedPath(r,[a,p,b],100,safe).filter(Boolean).length,3);
  }
  assert.equal(projectedPath(r,[a,world(60,60),b],100,()=>false).filter(Boolean).length,3);
  const kink=[world(10,60),world(60,60.2),world(110,60)];
  assert.equal(projectedPath(r,kink,100,safe).filter(Boolean).length,2);
  r.begin({...cam,focal:200});assert.equal(projectedPath(r,kink,200,safe).filter(Boolean).length,3);
});

test('near-plane exits and null gaps never connect unrelated visible runs',()=>{
  const r=view();
  for(const gap of [null,point(0,-1,0)]){
    r.begin(cam);
    const path=[world(14,64),world(36,64),gap,world(96,64),world(114,64)];
    r.stroke(projectedPath(r,path,100,safe),ink,2,rim);
    assert.ok(r.depth[at(24,64)]>0&&r.depth[at(104,64)]>0);
    assert.equal(r.depth[at(64,64)],0);
  }
});

test('scene trail defaults on, accepts separate runs and hides without mutating input',()=>{
  const canvas={clientWidth:320,clientHeight:240,getContext:()=>ctx,addEventListener(){}};
  const scene=createScene(canvas),grid=flat(),frame={drone:point(0,0,5),attached:false};
  const path=[-5,-2,2,5].map(x=>point(x,2,5)),copy=structuredClone(path);
  const draw=(trail,options={})=>{
    scene.draw(grid,frame,{length:6},trail,{camera:'north',...options});return ctx.image.data.slice();
  };
  const empty=draw([]),visible=draw(path),runs=draw([path.slice(0,2),path.slice(2)]);
  assert.notDeepEqual(visible,empty);assert.notDeepEqual(runs,visible);assert.notDeepEqual(runs,empty);
  assert.deepEqual(draw(path,{trail:false}),empty);assert.deepEqual(draw(path,{trail:true}),visible);
  assert.deepEqual(path,copy);scene.destroy();
});
