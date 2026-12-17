import test from 'node:test';
import assert from 'node:assert/strict';
import { createCable } from '../web/core/cable.mjs';
import { boxContact, segmentPair, terrainQuery } from '../web/core/cable-geometry.mjs';
import { vec, add, sub, mul, norm, rotate, boxInertia, createBody, resolveContacts } from '../web/core/rigid.mjs';
import { createBridle } from '../web/core/bridle.mjs';
import { createMaterial } from '../web/core/material.mjs';
import { inspectSite } from '../web/core/rigging.mjs';
import { createHull, land } from '../web/core/rigid-contact.mjs';
import { geometry } from '../web/core/terrain.mjs';
import { buildTerrain } from '../web/core/pads.mjs';

const dt = 1/480;
const prescribed = (p,v=vec()) => ({ position:()=>p, velocity:()=>v, invMass:()=>0, impulse(){} });
function terrain(height=()=>0, step=1) {
  const n = 11, heights = Array.from({length:n*n},(_,i) => height((i%n-5)*step,(Math.floor(i/n)-5)*step));
  return { n, step, heights, mask:Array(n*n).fill(1) };
}
const clear = { ground:false, cargo:false, self:false, branch:false, sliding:false };

test('自由张紧索与原求解逐步一致，贴面吊耳不触发接触', () => {
  const site = { width:1, depth:1, height:1 };
  function fixture(enabled) {
    const load = createBody(20,boxInertia(20,1,1,1),vec(0,0,2));
    const cable = createCable(prescribed(vec(0,0,8.51)),load.point(vec(0,0,0.5)),{
      length:6, contact:enabled && { grid:terrain(), load, site, branches:[] },
    });
    return () => {
      load.v.z -= 9.81*dt;
      cable.step(dt);
      load.drift(dt);
      assert.deepEqual(cable.contactState,clear);
      return [cable.nodes(),...cable.tensions,load.v];
    };
  }
  const before = fixture(false), after = fixture(true);
  for (let i=0; i<480; i++) assert.deepEqual(after(),before());
});

for (const beam of [false,true]) for (const segments of [4,8,16]) {
  test(`${beam?'长梁':'箱体'} ${segments} 段完全竖直下降、堆放、再收紧`, () => {
    const site = beam ? { width:4, depth:0.4, height:0.4 } : { width:1, depth:1, height:1 };
    const h = vec(site.width/2,site.depth/2,site.height/2);
    const load = createBody(22,boxInertia(22,site.width,site.depth,site.height),vec(0,0,h.z));
    const bottom = load.point(vec(0,0,h.z+(beam?0.9:0)));
    const p = add(bottom.position(),vec(0,0,6)), velocity = vec();
    const cable = createCable(prescribed(p,velocity),bottom,{
      length:6, segments, contact:{ grid:terrain(), load, site },
    });
    const events = new Set();
    let recovered = false, minSegment = Infinity, minSeparation = Infinity;
    for (let i=0; i<3360; i++) {
      velocity.z = i<1296 ? -2 : i<1824 ? 0 : i<3120 ? 2 : 0;
      cable.step(dt);
      p.z += dt*velocity.z;
      // A clamped fixture absorbs all reaction impulses after each step.
      load.v = vec(); load.omega = vec(); load.L = vec();
      const points = cable.nodes();
      assert.equal(points.length,segments+1);
      let length = 0;
      for (let j=0; j<segments; j++) {
        const a = points[j], b = points[j+1], d = norm(sub(a,b));
        length += d;
        minSegment = Math.min(minSegment,d);
        assert.ok(a.z>=0.004);
        const end = !beam && j===segments-1 ? add(b,mul(sub(a,b),0.04/d)) : b;
        const hit = boxContact(sub(a,load.p),sub(end,load.p),h,0.004-1e-8);
        assert.equal(hit,undefined,`步 ${i} 段 ${j} 进入载荷半径范围`);
        for (let k=j+2; k<segments; k++) {
          const pair = segmentPair(a,b,points[k],points[k+1]);
          minSeparation = Math.min(minSeparation,pair.distance);
        }
      }
      if (i===1823) {
        assert.ok(Math.abs(length-6)<0.08 && points.some(q=>Math.hypot(q.x,q.y)>0.2));
        assert.deepEqual(JSON.parse(JSON.stringify(cable.contactState)),cable.contactState);
      }
      assert.equal(cable.contactState.branch,false);
      for (const k in cable.contactState) if (cable.contactState[k]) events.add(k);
      if (i>=3120 && cable.bottomTension>0.1) recovered = true;
    }
    assert.ok(minSegment>0.95*6/segments && minSeparation>=0.008);
    assert.ok(events.has('cargo') && recovered);
    if (beam) assert.ok(events.has('ground'));
    if (segments===16) assert.ok(events.has('self'));
    assert.deepEqual(cable.contactState,clear);
  });
}

test('斜坡上静摩擦抵消切向重力，无摩擦时下滑', () => {
  const slope = 0.15, grid = terrain(x=>slope*x), z = 0.0041*Math.hypot(slope,1);
  function run(friction) {
    const cable = createCable(prescribed(vec(0,-1,z)),prescribed(vec(0,1,z)),{
      length:2, segments:2, contact:{ grid, friction },
    });
    for (let i=0; i<80; i++) cable.step(dt);
    assert.ok(cable.contactState.ground);
    assert.equal(cable.contactState.sliding,!friction);
    return cable.nodes()[1].x;
  }
  assert.ok(Math.abs(run(0.45))<1e-8);
  assert.ok(run(0)<-0.01);
});

test('段中部跨脊、平台补片、无效地形', () => {
  const grid = terrain(x=>x===0?0.1:0);
  const cable = createCable(prescribed(vec(-0.8,0,0.099)),prescribed(vec(2,0,0.099)),{
    length:2.8, segments:2, gravity:0, contact:{ grid },
  });
  cable.step(dt);
  const [a,b] = cable.nodes();
  assert.ok(cable.contactState.ground && a.z+(b.z-a.z)*(-a.x)/(b.x-a.x)>=0.104);
  const base = terrain(x=>0.2*x,10);
  const pads = buildTerrain({ ...base,...geometry(base), light:base.mask },[{id:'A',x:0,y:0}]);
  const segment = [vec(-10,1,0.003),vec(-5,1,0.003),0.004];
  assert.equal(terrainQuery(base)(...segment),undefined);
  assert.ok(terrainQuery(pads)(...segment));
  grid.mask[60] = 0;
  assert.throws(()=>terrainQuery(grid)(a,b,0.004), /无效地形/);
  assert.throws(()=>terrainQuery(grid)(vec(8),vec(9),0.004), /越界/);
});

test('高速运动载荷扫过段中部，产生反冲量和偏心力矩', () => {
  const site = { width:0.1, depth:0.4, height:0.06 };
  const load = createBody(20,boxInertia(20,0.1,0.4,0.06),vec(-0.5,0.1,0));
  load.v.z = 20;
  const cable = createCable(prescribed(vec(-1,0,0.06)),prescribed(vec(1,0,0.06)),{
    length:2, segments:2, gravity:0, contact:{ load, site },
  });
  cable.step(1/120);
  load.drift(1/120);
  assert.ok(cable.contactState.cargo && load.v.z<20 && load.L.x>0);
  const [x,y,z,w] = load.q;
  const [a,b] = cable.nodes().map(p=>rotate([-x,-y,-z,w],sub(p,load.p)));
  assert.ok(b.z>0.03);
  assert.equal(boxContact(a,b,vec(0.05,0.2,0.03),0.004),undefined);
});

test('分支跳过共钩末段，扫到其他段时钩端与吊耳均受反冲量', () => {
  const hook = createBody(2,vec(1,1,1),vec()), a = hook.point(vec());
  const eye = createBody(10,vec(1,1,1),vec(0.02,0,1.8)), b = eye.point(vec());
  const cable = createCable(prescribed(vec(0,0,4)),a,{
    length:4, segments:4, gravity:0, contact:{ branches:[{a,b},{a,b:prescribed(vec(1,0,-1))}] },
  });
  cable.step(dt);
  assert.equal(cable.contactState.self,false);
  eye.v.x = -10;
  cable.step(0.004);
  hook.drift(0.004); eye.drift(0.004);
  assert.ok(cable.contactState.branch && cable.contactState.self && hook.v.x>0 && eye.v.x>-10);
  const points = cable.nodes();
  const hit = segmentPair(points[2],points[3],hook.p,eye.p);
  assert.ok(hit.delta.x<0 && hit.distance>=0.008);
});

test('退化段、平行段、段中交叉和箱角的最近点', () => {
  const a = vec(-1), b = vec(1);
  assert.equal(segmentPair(a,b,vec(0,-1),vec(0,1)).distance,0);
  assert.equal(segmentPair(a,b,vec(0,2),vec(3,2)).distance,2);
  assert.equal(segmentPair(a,b,vec(0,2),vec(0,2)).distance,2);
  const h = vec(1,1,1);
  assert.equal(boxContact(vec(-2,1.003,1.003),vec(2,1.003,1.003),h,0.004),undefined);
  const hit = boxContact(vec(-2,1.002,1.002),vec(2,1.002,1.002),h,0.004);
  assert.ok(Math.abs(hit.distance-Math.sqrt(2)*0.002)<1e-12);
});

// A prescribed upper support, independent of flight control and mission rules.
// Measure after the body drift, floor solver and junction correction.
for (const kind of ['box','beam']) for (const segments of [4,8,16]) {
  test(`${kind} ${segments} 段刚体落地与分支联动`, t => {
    const grid = terrain(()=>0,5), site = inspectSite(grid,0,0,kind);
    const half = vec(site.width/2,site.depth/2,site.height/2);
    const load = createBody(20,boxInertia(20,site.width,site.depth,site.height),site.center);
    const rig = kind==='beam' ? createBridle(load,site,1.5) : null;
    const bottom = rig?.bottom ?? load.point(vec(0,0,half.z));
    const scan = createHull(grid,load,site,site.center);
    let hull = scan();
    const anchor = add(bottom.position(),vec(0,0,6)), velocity = vec();
    const top = prescribed(anchor,velocity), branches = rig?.ports ?? [];
    const cable = createCable(top,bottom,{ length:6,segments,contact:{ grid,load,site,branches } });
    const material = createMaterial(top,load,cable);
    let minCargo = Infinity, minGround = Infinity, minSelf = Infinity, minBranch = Infinity, contacts = 0;
    for (let i=0; i<1920; i++) {
      velocity.z = anchor.z<1.6 ? 0 : -Math.min(2,i/100);
      load.kick(vec(0,0,-9.81*dt*load.mass),vec());
      if (rig) rig.hook.v.z -= dt*9.81;
      cable.step(dt);
      material.step(dt,i*dt);
      rig?.step(dt,i*dt);
      if (hull.grounded) resolveContacts(hull.contacts);
      load.drift(dt);
      rig?.hook.drift(dt);
      const next = scan();
      assert.equal(land(load,next,hull.grounded),'');
      hull = next;
      rig?.contact(grid);
      anchor.z += dt*velocity.z;
      const world = cable.nodes(), [x,y,z,w] = load.q;
      const local = world.map(p=>rotate([-x,-y,-z,w],sub(p,load.p)));
      if (cable.contactState.branch) {
        assert.ok(cable.contactState.self);
        contacts++;
      }
      for (let j=0; j<segments; j++) {
        const a = local[j], b = local[j+1], d = norm(sub(a,b));
        assert.ok(d>0.95*6/segments);
        minGround = Math.min(minGround,world[j].z);
        const end = !rig && j===segments-1 ? add(b,mul(sub(a,b),0.04/d)) : b;
        const hit = boxContact(a,end,half,0.01);
        if (hit) minCargo = Math.min(minCargo,hit.distance);
        for (let k=j+2; k<segments; k++) {
          minSelf = Math.min(minSelf,segmentPair(a,b,local[k],local[k+1]).distance);
        }
        if (j<segments-1) for (const leg of branches) {
          const pair = segmentPair(world[j],world[j+1],leg.a.position(),leg.b.position());
          minBranch = Math.min(minBranch,pair.distance);
        }
      }
    }
    t.diagnostic(`最近距离 m  载荷 ${minCargo}  地面 ${minGround}  自碰 ${minSelf}  分支 ${minBranch}  分支接触步 ${contacts}`);
    assert.ok(minCargo>=0.004 && minGround>=0.004 && minSelf>=0.008 && minBranch>=0.008);
    if (rig && segments>=8) assert.ok(contacts>0);
  });
}
