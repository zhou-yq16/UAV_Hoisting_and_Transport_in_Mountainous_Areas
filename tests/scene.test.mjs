import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare} from '../web/render.mjs';
import {buildTerrain} from '../web/core/pads.mjs';
import {surface} from '../web/core/terrain.mjs';
import {axes,camera,dot,norm,point,transform} from '../web/scene-camera.mjs';
import {raster,rgb,terrainMesh} from '../web/scene-raster.mjs';
import {createScene} from '../web/scene.mjs';

function fixture(){
  const nx=15,ny=11;
  const base=prepare({nx,ny,stepX:21,stepY:23,mask:Array(nx*ny).fill(1),
    heights:Array.from({length:nx*ny},(_,i)=>2500+(i%nx)*2+Math.floor(i/nx)*.8)});
  return buildTerrain(base,[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
}
const grid=fixture(),z=grid.pads[0].z;
const frame={time:.5,drone:point(0,0,z+10),cargo:point(0,0,z+3),hook:point(0,0,z+3.5),attached:true,yaw:Math.PI/2};
const config={length:6,kind:'box',windX:4};
const ctx={createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(image){this.image=image;},
  fillText(){},beginPath(){},arc(){},stroke(){},fill(){},moveTo(){},lineTo(){}};
const close=(a,b,eps=1e-8)=>assert.ok(Math.abs(a-b)<eps,`${a} ≠ ${b}`);
const pose=(mode,f=frame)=>camera(grid,f,config,mode,{},400,300);

test('ENU yaw, quaternion sign and body tilt, including FPV roll',()=>{
  const yaw=axes(null,Math.PI/2),q=axes([0,0,-1,1]);
  for(let i=0;i<3;i++)close(dot(yaw[i],q[i]),1);
  const center=point(4,5,6),p=transform(center,q)(3,2,1);
  assert.deepEqual(p,point(6,2,7));
  const fpv=pose('fpv',{...frame,droneQ:[0,1,0,1]});
  close(fpv.right.z,-1);close(fpv.eye.y,.65);
  close(pose('top').up.x,1);close(pose('north').up.y,1);
  close(pose('chase').forward.y,0);
});

test('all cameras have an orthonormal basis and are deterministic on seek',()=>{
  const moved={...frame,yaw:.12,drone:point(.001,0,z+10),cargo:point(.001,0,z+3)};
  for(const name of ['chase','orbit','north','top','cargo','fpv','route']){
    const a=pose(name),b=pose(name,moved);
    for(const axis of [a.forward,a.up,a.right])close(norm(axis),1);
    close(dot(a.right,a.up),0);close(dot(a.up,a.forward),0);close(dot(a.right,a.forward),0);
    assert.deepEqual(a,pose(name));
    if(name==='route')assert.deepEqual(a,b);
    if(name==='orbit'||name==='cargo'||name==='north')close(b.eye.x-a.eye.x,.001);
  }
});

test('exact flattened patch and transition elevations at pixel centres, NoData remains empty',()=>{
  const r=raster(ctx,201,201),mesh=terrainMesh(grid);
  const top={eye:point(0,0,z+100),forward:point(0,0,-1),up:point(0,1,0),right:point(1,0,0),focal:100};
  r.begin(top);r.terrain(mesh);
  for(let j=10;j<192;j+=7)for(let i=10;i<192;i+=7){
    const depth=r.depth[j*201+i],x=(i-100)/100/depth,y=(100-j)/100/depth;
    assert.ok(depth>0);close(top.eye.z-1/depth,surface(grid,x,y).z,2e-5);
  }
  const gap=fixture();gap.mask[(gap.ny>>1)*gap.nx+(gap.nx>>1)]=0;
  r.begin(top);r.terrain(terrainMesh(gap));assert.equal(r.depth[100*201+100],0);
});

test('near-plane crossings are clipped; hidden lines and faces do not bleed through',()=>{
  const r=raster(ctx,100,100),center=50*100+50;
  r.begin({eye:point(0,0,0),right:point(1,0,0),up:point(0,0,1),forward:point(0,1,0),focal:60});
  r.tri(point(-1,2,-1),point(1,2,-1),point(0,2,1),rgb(20,30,40));
  const pixel=r.pixels[center];close(r.depth[center],.5);
  r.line(point(-20,4,0),point(20,4,0),rgb(0,0,0),4);
  r.tri(point(-2,4,-2),point(2,4,-2),point(0,4,2),rgb(200,100,50));
  assert.equal(r.pixels[center],pixel);
  r.tri(point(-1,1,-.5),point(1,1,-.5),point(0,-.2,1),rgb(100,90,80));
  assert.notEqual(r.pixels[center],pixel);
  assert.ok(r.depth.every(d=>d>=0&&d<=12.50001));
  assert.equal(r.visible(r.project(point(0,-2,0))),false);
});

test('Legacy records, rigid poses and wind layers change only the rendered image',()=>{
  const canvas={clientWidth:400,clientHeight:300,getContext:()=>ctx,addEventListener(){}};
  const scene=createScene(canvas),copy=structuredClone(frame);
  function draw(f=frame,o={},c=config){
    scene.draw(grid,f,c,[],o);return ctx.image.data.slice();
  }
  const before=draw();
  assert.notDeepEqual(before,draw({...frame,nodes:[frame.drone,point(0,1,z+7),frame.hook]}));
  assert.notDeepEqual(before,draw({...frame,cargoQ:[0,1,0,4]}));
  assert.notDeepEqual(before,draw({...frame,droneQ:[.1,0,0,1]}));
  assert.notDeepEqual(before,draw(frame,{arrows:true,layer:5}));
  assert.ok(scene.stats.arrows>0);
  assert.deepEqual(before,draw(frame,{arrows:true,layer:5},{...config,windX:0}));
  const route=draw(frame,{camera:'route'});
  assert.deepEqual(before,draw());assert.deepEqual(route,draw(frame,{camera:'route'}));
  assert.deepEqual(copy,frame);
  scene.destroy();const n=scene.stats.frames;draw();assert.equal(scene.stats.frames,n);
});

test('coupled snapshot, offset anchor and all seven cameras share the same immutable inputs',async()=>{
  const {createCoupledFlight}=await import('../web/core/coupled.mjs');
  const settings={...config,offset:.45,loadOffset:.12,windX:1};
  const flight=createCoupledFlight(grid,settings),first=flight.snapshot();
  close(first.nodes[0].x-first.drone.x,.45);
  close(first.nodes.at(-1).x-first.cargo.x,.12);
  for(let i=0;i<24;i++)flight.step({up:.35,yaw:.1});
  const f=flight.snapshot(),copy=structuredClone(f);
  assert.ok(!f.error,f.error);assert.ok(f.nodes.length>2);
  const scene=createScene({clientWidth:480,clientHeight:300,getContext:()=>ctx,addEventListener(){}});
  for(const camera of ['chase','orbit','fpv','top','north','cargo','route']){
    scene.draw(grid,f,settings,[first.drone,f.drone],{camera,arrows:true,trees:true,layer:5});
    assert.equal(scene.stats.camera.mode,camera);
    assert.ok(Number.isFinite(scene.stats.camera.eye.z));
  }
  assert.equal(scene.stats.frames,7);assert.deepEqual(f,copy);
  scene.destroy();
});
