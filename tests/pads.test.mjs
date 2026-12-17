import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare,render} from '../web/render.mjs';
import {buildTerrain} from '../web/core/pads.mjs';
import {surface,support,profile} from '../web/core/terrain.mjs';
import {inspectSite} from '../web/core/rigging.mjs';

const near=(a,b,eps=1e-8)=>assert.ok(Math.abs(a-b)<=eps,`${a} ≠ ${b}`);
const A={id:'A',x:-32.4,y:7},B={id:'B',x:29.3,y:14};
function rectangle(fn=(x,y)=>3100+.2*x-.08*y,stepX=43,stepY=22){
  const nx=13,ny=9;
  const heights=Array.from({length:nx*ny},(_,i)=>fn((i%nx-6)*stepX,(Math.floor(i/nx)-4)*stepY));
  return prepare({nx,ny,stepX,stepY,heights,mask:heights.map(()=>1),query:'code=slope',code:'slope'});
}
function canvas(clientWidth=501,clientHeight=333){
  const c={clientWidth,clientHeight,getContext:()=>({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),
    putImageData(image){c.pixels=image.data;}
  })};
  return c;
}

test('任务网格保留 DEM 和 query，重建或清空时原网格与剖面不变',()=>{
  const base=rectangle(),before=structuredClone(base),line=profile(base,A.y);
  const g=buildTerrain(base,[A,B]);
  assert.equal(g.query,base.query);assert.equal(g.code,base.code);
  assert.equal(g.heights,base.heights);assert.equal(g.mask,base.mask);
  assert.deepEqual(g.pads,[A,B].map(p=>({...p,z:surface(base,p.x,p.y).z,size:30,transition:15})));
  assert.ok(g.patches.size<(base.nx-1)*(base.ny-1));
  assert.equal(buildTerrain(base,[]),base);
  assert.deepEqual(profile(buildTerrain(base),A.y),line);
  assert.deepEqual(base,before);
});

test('非格点中心的 30 m 平台恒高，过渡带接回原坡面，箱和梁底面均无间隙',()=>{
  const base=rectangle(),g=buildTerrain(base,[A]),[{x,y,z}]=g.pads;
  for(const dx of [-15,-10,0,13,15])for(const dy of [-15,0,6,15]){
    const p=surface(g,x+dx,y+dy);near(p.z,z);near(p.slope,0);
  }
  for(const kind of ['box','beam']){
    assert.equal(inspectSite(base,x,y,kind).allowed,false);
    const foot=inspectSite(g,x,y,kind);
    assert.equal(foot.allowed,true);near(foot.bottom,z);near(foot.gap,0);
  }
  near(support(g,x,y,30,30).gap,0);
  for(const r of [15,18.75,22.5,26.25,30,32]){
    const h=surface(base,x+r,y).z;
    near(surface(g,x+r,y).z,z+(h-z)*Math.min(1,(r-15)/15));
  }
  const foot=support(g,x+15,y,15,1);
  near(foot.bottom,surface(g,x+22.5,y-.5).z);near(foot.gap,foot.bottom-z);
});

test('共享粗单元的两处过渡带各自独立，重建顺序不影响结果，原始对角线外形保留',()=>{
  const base=rectangle((x,y)=>3000+10*Math.sin(x+y));
  const both=buildTerrain(base,[A,B]),reversed=buildTerrain(base,[B,A]);
  for(const p of [A,B]){
    const one=buildTerrain(base,[p]);
    for(let i=-30;i<=30;i+=2)for(let j=-30;j<=30;j+=3){
      const x=p.x+i,y=p.y+j,h=surface(one,x,y).z;
      near(surface(both,x,y).z,h);near(surface(reversed,x,y).z,h);
      if(Math.max(Math.abs(i),Math.abs(j))===30)near(h,surface(base,x,y).z);
    }
  }
  for(const faces of both.patches.values()){
    let area=0;
    for(const [a,b,c] of faces){
      const d=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
      assert.ok(d>0);area+=d/2;
      const x=(a.x+b.x+c.x)/3,y=(a.y+b.y+c.y)/3;
      near(surface(both,x,y).z,(a.z+b.z+c.z)/3);
      if([A,B].every(p=>Math.max(Math.abs(x-p.x),Math.abs(y-p.y))>30))
        near(surface(both,x,y).z,surface(base,x,y).z);
    }
    near(area,base.stepX*base.stepY);
  }
});

test('矩形网格剖面包含全部边界，剖面段内部与三角面一致，支撑识别底面内峰值',()=>{
  const base=rectangle((x,y)=>4000-Math.abs(x)-Math.abs(y),27.111,19.72);
  const g=buildTerrain(base,[{id:'A',x:33,y:2}]);
  const line=profile(g,2);
  for(const x of [3,18,48,63])assert.ok(line.some(p=>Math.abs(p.x-x)<1e-8));
  for(const y of [-28,-13,-1.37,0,2,17,19.72,32]){
    const samples=profile(g,y);
    for(let i=1;i<samples.length;i++){
      const a=samples[i-1],b=samples[i];assert.ok(b.x>a.x);
      near(surface(g,(a.x+b.x)/2,y).z,(a.z+b.z)/2);
    }
  }
  const f=support(g,12,1,32,10);near(f.bottom,4000);near(f.lift,4000-surface(g,12,1).z);
});

test('整平或过渡区越界、重叠、缺值和重复编号均拒绝，过渡外缘允许相接',()=>{
  const base=rectangle(()=>0,10,10),p={id:'A',x:-30,y:0};
  for(const invalid of [{...p,x:-30.01},{...p,y:11},{...p,x:NaN},{...p,id:'C'}])
    assert.throws(()=>buildTerrain(base,[invalid]),RangeError);
  assert.throws(()=>buildTerrain(base,[p,p]),/重复/);
  for(const x of [-23,1,29.99])assert.throws(()=>buildTerrain(base,[p,{id:'B',x,y:10}]),/重叠/);
  near(buildTerrain(base,[p,{id:'B',x:30,y:10}]).pads[0].z,0);
  for(const i of [4*base.nx+3,6*base.nx+5]){
    const masked=structuredClone(base);masked.mask[i]=0;
    assert.throws(()=>buildTerrain(masked,[p]),/无效/);
    const broken=structuredClone(base);broken.heights[i]=NaN;
    assert.throws(()=>buildTerrain(broken,[p]),/无效/);
  }
});

test('掩膜空洞在局部细分后仍截断剖面，不支撑、不拾取',()=>{
  const base=rectangle(),i=4*base.nx+9;base.mask[i]=0;
  const g=buildTerrain(base,[A]),c=canvas();
  assert.equal(surface(g,120,-4),null);assert.equal(support(g,85,-4,4,1),null);
  assert.equal(profile(g,0).filter(p=>!p).length,2);
  const camera=render(c,g,{yaw:0,pitch:Math.PI/2,focus:g.pads[0],metersPerPixel:1});
  const hole=camera.locate({x:120,y:-4,z:3100});assert.equal(camera.pick(hole.x,hole.y),null);
});

test('局部正交相机按 CSS 像素定标，俯视、倾斜与快速缓冲均精确回投，遮挡和出屏不可见',()=>{
  const g=buildTerrain(rectangle(),[A,B]),focus=g.pads[0];
  for(const fast of [false,true])for(const [yaw,pitch] of [[0,Math.PI/2],[-.73,1.12]]){
    const c=canvas(),view={yaw,pitch,exag:1.2,zoom:8,panX:8.4,panY:-4.7,focus,metersPerPixel:.27};
    const camera=render(c,g,view,fast),center=camera.locate(focus);
    near(camera.scale,1/.27);near(center.x,c.clientWidth/2+8.4);near(center.y,c.clientHeight/2-4.7);
    near(camera.locate({...focus,x:focus.x+Math.cos(yaw),y:focus.y+Math.sin(yaw)}).x-center.x,1/.27);
    assert.equal(camera.locate({...focus,z:focus.z-1}).visible,false);
    assert.equal(camera.locate({...focus,x:999}).visible,false);
    for(const [dx,dy] of [[0,0],[15,.4],[16.22,7.4],[-19.2,-20.3],[28.1,9.7],[31,7]]){
      const p=surface(g,focus.x+dx,focus.y+dy),q=camera.locate(p);assert.ok(q.visible);
      const [x,y]=camera.pick(q.x,q.y);near(x,p.x);near(y,p.y);
    }
  }
});

test('平台土色与 A 绿 B 橙边线写入实际深度缓冲对应的像素',()=>{
  const c=canvas(480,320),g=buildTerrain(rectangle(),[A,B]);
  const camera=render(c,g,{yaw:0,pitch:Math.PI/2,focus:{x:0,y:0,z:3100},metersPerPixel:.25});
  function color(p){
    const {x,y}=camera.locate(p);
    const i=4*(Math.round(y*c.height/c.clientHeight)*c.width+Math.round(x*c.width/c.clientWidth));
    return Array.from(c.pixels.slice(i,i+3));
  }
  for(const p of g.pads){
    assert.deepEqual(color(p),[232,211,170]);
    assert.deepEqual(color({...p,x:p.x+15}),p.id==='A'?[16,151,88]:[241,119,29]);
  }
});
