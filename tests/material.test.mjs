import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMaterial} from '../web/core/material.mjs';
import {vec,createBody} from '../web/core/rigid.mjs';
function fixture(config){
  const a=createBody(2,vec(1,1,1),vec(0,0,3)),b=createBody(1,vec(1,1,1),vec());
  const cable={nodes:()=>[a.p,b.p],tensions:new Float64Array([10,11,12])};
  a.kick(vec(),vec(0,0,1));
  return {a,b,cable,m:createMaterial(a,b,cable,config)};
}
test('自由转钩不传递扭矩，锁定转钩在受拉时传递等大反向角冲量',()=>{
  const free=fixture({});free.m.step(.01,0);assert.equal(free.a.L.z,1);
  const {a,b,cable,m}=fixture({swivel:false});
  for(let i=0;i<480;i++)m.step(1/480,i/480);
  assert.ok(m.snapshot().twist>0&&m.snapshot().torque>0&&b.L.z>0);
  assert.ok(Math.abs(a.L.z+b.L.z-1)<1e-12);
  cable.tensions[1]=0;m.step(.01,1);assert.equal(m.snapshot().torque,0);
});
test('断裂按每段的连续超限时长判断，短峰复位，冻结断点与时间',()=>{
  const {cable,m}=fixture({breakForce:11,breakDelay:.02});
  m.step(.01,0);cable.tensions.fill(0);m.step(.01,.01);
  cable.tensions.set([12,90,20]);m.step(.01,.02);assert.equal(m.failed,'');
  m.step(.01,.03);assert.match(m.failed,/第 2 段/);
  const s=m.snapshot();assert.equal(s.rupture.time,.04);assert.equal(s.breakIndex,1);
  cable.tensions.fill(0);m.step(.01,.04);assert.deepEqual(m.snapshot(),s);
  assert.throws(()=>fixture({breakDelay:-1}),RangeError);
});
