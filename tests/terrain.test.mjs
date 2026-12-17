import test from 'node:test';
import assert from 'node:assert/strict';
import {surface,support,profile,checkMass} from '../web/core/terrain.mjs';
import {render, prepare} from '../web/render.mjs';

function fixture(fn, n=5, step=30) {
  const heights=Array.from({length:n*n}, (_,i)=>fn((i%n-(n-1)/2)*step,(Math.floor(i/n)-(n-1)/2)*step));
  return {n,step,heights,mask:heights.map(()=>1)};
}
const near=(a,b,eps=1e-9)=>assert.ok(Math.abs(a-b)<eps,`${a} / ${b}`);

test('斜坡与四角坐标、坡度和朝上法向',()=>{
  const g=fixture((x,y)=>3000+x*.2-y*.1);
  for(const [x,y] of [[-60,-60],[-60,60],[60,60],[60,-60],[42,-27],[0,0]]){
    const p=surface(g,x,y);
    near(p.z,3000+x*.2-y*.1);
    near(p.slope,Math.atan(Math.hypot(.2,.1))*180/Math.PI);
    near(p.normal[0]/p.normal[2],-.2);near(p.normal[1]/p.normal[2],.1);
  }
});

test('三角面与东西向剖面的对角线折点一致',()=>{
  const g=fixture((x,y)=>x===0&&y===0?60:0,3);
  near(surface(g,20,10).z,20);near(surface(g,10,20).z,20);
  near(profile(g,10).find(p=>p.x===10).z,40);
});

test('拒绝越界、缺值和非有限坐标，零高程有效',()=>{
  const g=fixture(()=>0);
  assert.equal(surface(g,0,0).z,0);
  assert.equal(surface(g,60.1,0),null);assert.equal(surface(g,NaN,0),null);
  g.mask[12]=0;
  assert.equal(surface(g,1,2),null);assert.equal(support(g,0,0),null);
  assert.equal(support(g,60,0),null);
});

test('20% 斜坡的 1 m 箱底抬升 0.10 m 后不穿地',()=>{
  const g=fixture(x=>.2*x);
  const f=support(g,0,0);
  near(f.lift,.1);near(f.gap,.2);
  for(let j=0;j<=10;j++)for(let i=0;i<=10;i++)assert.ok(surface(g,i/10-.5,j/10-.5).z<=f.bottom+1e-8);
});

test('底面跨越网格内部山脊与对角线，检查角点之外的极值',()=>{
  const g=fixture((x,y)=>10-Math.abs(x-y));
  const f=support(g,.3,0,2,1);near(f.bottom,10);
  near(support(fixture((x,y)=>10-Math.abs(x)-Math.abs(y)),2,3,12,12).bottom,10);
});

test('双电吊运质量核算包含绳钩，超海拔拒绝外推',()=>{
  near(checkMass(0).limit,149.9);near(checkMass(4000).limit,140);near(checkMass(4500).limit,135);
  near(checkMass(4250).limit,137.5);assert.equal(checkMass(4250).interpolated,true);
  const m=checkMass(4500,{cargo:40});near(m.total,136.1);assert.equal(m.allowed,false);
  assert.equal(checkMass(4500.1).limit,null);assert.equal(checkMass(-1).allowed,false);
  assert.throws(()=>checkMass(0,{cargo:-1}),RangeError);
});

test('正交视图和倾斜视图拾取回投，与计算面在像素内一致',()=>{
  globalThis.window={devicePixelRatio:1};
  const canvas={clientWidth:600,clientHeight:440,getContext:()=>({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),putImageData(){} })};
  const g=prepare(fixture((x,y)=>x*.08+y*.1,21));
  for (const [yaw,pitch,exag] of [[0,Math.PI/2,1],[-.4,.74,1],[.2,.85,2]]){
    const camera=render(canvas,g,{yaw,pitch,exag,zoom:1,panX:0,panY:0,contours:true});
    for(const [x,y] of [[0,0],[-20,110],[70,-50]]){
      const pt=camera.locate(surface(g,x,y));assert.ok(pt.visible);
      const [px,py]=camera.pick(pt.x,pt.y);
      near(px,x,3);near(py,y,3);near(surface(g,px,py).z,x*.08+y*.1,.5);
    }
    assert.equal(camera.pick(0,0),null);
  }
});

function rectangle(fn){
  const nx=9,ny=5,stepX=40,stepY=20;
  const heights=Array.from({length:nx*ny},(_,i)=>fn((i%nx-4)*stepX,(Math.floor(i/nx)-2)*stepY));
  return {nx,ny,stepX,stepY,heights,mask:heights.map(()=>1)};
}

test('矩形网格按双轴间距计算坡度、剖面折点与支撑最高点',()=>{
  const g=rectangle((x,y)=>100-Math.abs(x-2*y));
  const p=surface(g,10,9);
  near(p.z,92);near(p.slope,Math.atan(Math.hypot(1,2))*180/Math.PI);
  near(profile(g,9).find(s=>s.x===18).z,100);
  const foot=support(g,19,9,8,2);
  near(foot.bottom,100);near(foot.gap,7);near(foot.lift,1);
  assert.equal(surface(g,0,40.01),null);assert.equal(support(g,159,0,4,.4),null);
  near(surface(g,-160,-40).z,20);
});

test('缺值处截断剖面，完整保留两侧有效单元的边界，跨越缺值的底面拒绝放置',()=>{
  const g=rectangle(x=>x);g.mask[2*g.nx+4]=0;
  const line=profile(g,0);
  assert.deepEqual(line.map(p=>p?.x??null),[-160,-120,-80,-40,null,null,40,80,120,160]);
  assert.equal(support(g,50,5,28,2),null);
  assert.ok(support(g,50,5,18,2));
});

test('矩形三维窗口拾取不受两轴比例和垂直夸张影响，缺值区域不可拾取',()=>{
  globalThis.window={devicePixelRatio:1};
  const canvas={clientWidth:820,clientHeight:440,getContext:()=>({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),putImageData(){} })};
  const g=rectangle((x,y)=>200+x*.05+y*.1);g.mask[g.nx+2]=0;prepare(g);
  for(const [yaw,pitch] of [[0,Math.PI/2],[-.6,.93],[1.5,1.4]]){
    const camera=render(canvas,g,{yaw,pitch,exag:2,zoom:1,panX:0,panY:0,contours:false});
    for(const [x,y] of [[140,30],[-140,-30],[20,-10]]){
      const pos=camera.locate(surface(g,x,y));assert.ok(pos.visible);
      const [u,v]=camera.pick(pos.x,pos.y);near(u,x,1);near(v,y,1);
    }
    const hole=camera.locate({x:-70,y:-15,z:195});
    assert.equal(camera.pick(hole.x,hole.y),null);
  }
});
