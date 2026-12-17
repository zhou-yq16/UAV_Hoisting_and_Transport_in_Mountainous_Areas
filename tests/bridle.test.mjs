import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridle } from '../web/core/bridle.mjs';
import { inspectSite } from '../web/core/rigging.mjs';
import { add, sub, mul, norm, cross, vec, createBody, boxInertia } from '../web/core/rigid.mjs';

const dt = 1/480;
function fixture(options = {}) {
  const grid = {n:5,step:5,heights:Array(25).fill(0),mask:Array(25).fill(1)};
  const site = inspectSite(grid,0,0,'beam');
  const load = createBody(20,boxInertia(20,site.width,site.depth,site.height),site.center);
  const sling = createBridle(load,site,1.5,options);
  return {grid,load,sling,hook:sling.hook};
}

test('只拉伸单支，另一支卸载，对吊耳产生正确的反向力矩并守恒线动量和角动量', () => {
  for (const sign of [-1,1]) {
    const {load,sling,hook} = fixture();
    hook.p.x += sign*.03;
    sling.step(dt);
    const legs = sling.snapshot(), index = sign > 0 ? 0 : 1;
    assert.ok(legs[index].tension > 0 && legs[1-index].tension === 0);
    assert.ok(sign*load.omega.y > 0 && load.v.z > 0 && hook.v.z < 0);
    const momentum = b => mul(b.v,b.mass);
    const angular = b => add(b.L,cross(b.p,momentum(b)));
    assert.ok(norm(add(momentum(load),momentum(hook))) < 1e-12);
    assert.ok(norm(add(angular(load),angular(hook))) < 1e-12);
  }
});

test('分支超限逐支计时，卸载清零，连续达到延迟才断裂', () => {
  const {sling,hook,load} = fixture({branchBreakForce:5, breakDelay:3*dt});
  function stretch(x,i) {
    hook.p.x = x;
    load.v = load.omega = load.L = hook.v = vec();
    sling.step(dt,i*dt);
  }
  for (const [i,x] of [.02,.02,-.02,.02,.02].entries()) {
    stretch(x,i);
    assert.equal(sling.failed,'');
  }
  stretch(.02,5);
  assert.match(sling.failed,/左分支.*断裂/);
  const [left,right] = sling.snapshot();
  assert.ok(left.broken && !right.broken);
  assert.equal(left.rupture.duration,3*dt);
  assert.equal(left.rupture.force,left.tension);
  for (const branchBreakForce of [NaN,-1]) assert.throws(() => fixture({branchBreakForce}),RangeError);
  assert.throws(() => fixture({breakDelay:-1}),RangeError);
});

test('钩端下落接触梁面时向梁传递冲量，滑出梁面时由地形托住', () => {
  const {grid,sling,hook,load} = fixture();
  hook.p = vec(1,0,.4);
  hook.v.z = -1;
  sling.contact(grid);
  assert.ok(hook.p.z > .4 && load.v.z < 0 && load.omega.y > 0);
  assert.ok(Math.abs(hook.v.z*hook.mass + load.v.z*load.mass + hook.mass) < 1e-12);
  hook.p = vec(3,0,.01);
  hook.v.z = -1;
  sling.contact(grid);
  assert.ok(hook.p.z > .01 && hook.v.z === 0);
});
