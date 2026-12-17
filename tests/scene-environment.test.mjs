import test from 'node:test';
import assert from 'node:assert/strict';
import {environment,environmentVectors} from '../web/scene-environment.mjs';
import {createWind,windArrows} from '../web/core/wind.mjs';
import {surface} from '../web/core/terrain.mjs';
import {vegetation} from '../web/core/vegetation.mjs';
import {camera,point} from '../web/scene-camera.mjs';
import {raster,rgb,terrainMesh} from '../web/scene-raster.mjs';
import {prepare} from '../web/render.mjs';

const n=121,w=800,h=480,levels=[5,10,30,60];
const base=()=>({n,step:30,mask:new Uint8Array(n*n).fill(1),heights:new Float64Array(n*n).fill(2600)});
const grid=prepare(base()),settings={forestVersion:1,windX:4,windY:3,seed:27,gust:.7,length:6};
const frame={time:2.5,drone:point(0,0,2800),cargo:point(0,0,2794)};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`);
const ctx={createImageData:()=>({data:new Uint8ClampedArray(w*h*4)})};

test('editor vectors are staggered before sampling, stay anchored across pans and omit holes',()=>{
  const g=base();g.mask[(n*n-1)/2]=0;
  for(let i=0;i<n*n;i++)g.heights[i]+=(i%n)*3+Math.sin(i)*2;
  const wind=createWind(g,settings),query={center:{x:10,y:15},spacing:30,radius:180,levels};
  const a=environmentVectors(g,wind,2,query),b=environmentVectors(g,wind,2,{...query,center:{x:0,y:0}});
  assert.ok(a.length>300);
  assert.equal(new Set(a.map(p=>`${p.x},${p.y}`)).size,a.length);
  assert.deepEqual(new Set(a.map(p=>p.level)),new Set(levels));
  assert.deepEqual(a.filter(p=>Math.hypot(p.x,p.y)<150),b.filter(p=>Math.hypot(p.x,p.y)<150));
  for(const p of a){
    assert.ok(Math.hypot(p.x-10,p.y-15)<=180);
    close(p.z,surface(g,p.x,p.y).z+p.level);
    const v=wind.sample(p,2);
    assert.deepEqual([p.vx,p.vy,p.vz,p.speed],[v.x,v.y,v.z,Math.hypot(v.x,v.y,v.z)]);
  }
  const single={...query,levels:[10]};
  assert.deepEqual(environmentVectors(g,wind,2,single),windArrows(g,wind,2,single));
});

function scene(){
  const r=raster(ctx,w,h),paint=environment(grid);
  const arrows=[];
  r.arrow=(p,end,color)=>arrows.push({p,end,color,screen:r.project(p)});
  function draw(options,config=settings,f=frame,mode='north',control={}){
    const cam=camera(grid,f,config,mode,control,w,h);
    r.begin(cam);arrows.length=0;
    const count=paint(r,cam,f,config,{arrows:true,...options});
    assert.equal(count,arrows.length);
    return arrows.slice();
  }
  return {r,draw};
}

test('screen distribution covers each quadrant, respects density limits, level and time',()=>{
  const {draw}=scene(),wind=createWind(grid,settings);
  const a=draw({levels}),sparse=draw({levels,density:.5}),dense=draw({levels,density:2});
  assert.ok(sparse.length<a.length&&a.length<dense.length);
  assert.deepEqual(sparse,draw({levels,density:.1}));assert.deepEqual(dense,draw({levels,density:5}));
  assert.deepEqual(a,draw({levels,density:1,layer:45}));
  for(let i=0;i<4;i++){
    const q=a.filter(({screen:s})=>Number(s.x>w/2)+2*Number(s.y>h/2)===i);
    assert.ok(q.length>=8);
    assert.deepEqual(new Set(q.map(({p})=>p.level)),new Set(levels));
  }
  for(const {p,end,screen} of a){
    assert.equal(screen.mask,0);close(p.z,2600+p.level);
    const v=wind.sample(p,frame.time),scale=(end.x-p.x)/v.x;
    assert.ok(scale>0);close(end.y,p.y+v.y*scale);close(end.z,p.z+v.z*scale);
    assert.deepEqual([p.vx,p.vy,p.vz],[v.x,v.y,v.z]);
  }
  const later=draw({levels},settings,{...frame,time:9});
  assert.notDeepEqual(later,a);assert.deepEqual(draw({levels}),a);
  assert.deepEqual(draw({levels:[]}),[]);
  assert.deepEqual(draw({layer:5}),draw({levels:[5]}));
});

test('speed colors, calm suppression, far field and occlusion',()=>{
  const {draw,r}=scene(),cfg={windX:8,shear:0};
  const blue=draw({layer:10},cfg);
  assert.ok(blue.length>10&&blue.every(a=>a.color===rgb(89,211,255)));
  cfg.windX=8.01;
  assert.ok(draw({layer:10},cfg).every(a=>a.color===rgb(255,157,60)));
  cfg.windX=0;assert.equal(draw({levels},cfg).length,0);
  const low={...frame,drone:point(0,0,2610),cargo:point(0,0,2604)};
  const forward=draw({levels},settings,low,'fpv');
  assert.ok(forward.some(a=>a.screen.z>540)&&forward.some(a=>a.screen.z<30));
  r.visible=()=>false;assert.deepEqual(draw({levels}),[]);
});

test('near crowns and distant forest use the same instances and leave collision independent of LOD',()=>{
  const {draw,r}=scene(),{trees,collision}=vegetation(grid,settings);
  const p=trees.find(t=>Math.abs(t.x)<120&&Math.abs(t.y)<120);
  const f={drone:point(p.x,p.y,p.z+p.height+8)},o={trees:true,arrows:false};
  draw(o,settings,f);const near=r.pixels.slice();
  assert.ok(r.depth.some(d=>d>0));
  draw(o,settings,f,'north',{zoom:120});
  assert.ok(r.depth.some(d=>d>0));
  draw({...o,trees:false},settings,f);assert.ok(r.depth.every(d=>!d));
  assert.match(collision({drone:p},settings),/机体/);
  draw(o,{...settings,seed:1234},f);assert.deepEqual(r.pixels,near);
  draw(o,{...settings,forestDensity:0},f);assert.ok(r.depth.every(d=>!d));
});

if(process.env.ENV_BENCH==='1')test('S2 moving views, four wind layers and forest',async t=>{
  const {execFileSync}=await import('node:child_process');
  const {buildTerrain}=await import('../web/core/pads.mjs');
  const data=execFileSync('python',['-B','-c',
    "from backend.terrain import build_window; import json; print(json.dumps(build_window('S2')))"],{maxBuffer:10e6});
  const g=buildTerrain(prepare(JSON.parse(data)),[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const z=g.pads[0].z,paint=environment(g),mesh=terrainMesh(g),r=raster(ctx,w,h);
  const start=performance.now(),forest=vegetation(g,settings);
  t.diagnostic(`${forest.trees.length} trees, build ${(performance.now()-start).toFixed(2)} ms`);
  for(const mode of ['chase','north','fpv','route']){
    const times=[];
    for(let i=0;i<45;i++){
      const f={time:i/30,drone:point(i/8,0,z+10),cargo:point(i/8,0,z+4)};
      const cam=camera(g,f,settings,mode,{},w,h);
      r.begin(cam);r.terrain(mesh);
      const begin=performance.now();
      const count=paint(r,cam,f,settings,{levels,trees:true,arrows:true});
      if(i>=5)times.push(performance.now()-begin);
      assert.ok(count>0);
    }
    times.sort((a,b)=>a-b);
    t.diagnostic(`${mode} ${w}×${h} environment only, median ${times[20].toFixed(2)}, p95 ${times[37].toFixed(2)} ms`);
  }
});
