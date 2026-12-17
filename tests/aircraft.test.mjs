import test from 'node:test';
import assert from 'node:assert/strict';
import { aircraftProfiles, aircraftProfile } from '../web/core/aircraft.mjs';
import { checkMass } from '../web/core/terrain.mjs';
import { createController } from '../web/core/coupled-control.mjs';
import { createCable } from '../web/core/cable.mjs';
import { createBody, vec, norm, add, mul, sub } from '../web/core/rigid.mjs';

const dt = 1/480;
const near = (a,b,eps=1e-9) => assert.ok(Math.abs(a-b) < eps, `${a} / ${b}`);
const bodyFor = a => createBody(a.mass, vec(...a.inertia), vec(0,0,10));

test('机型选择与 JSON 快照独立，历史参数优先于同名预设', () => {
  assert.deepEqual(aircraftProfile(), aircraftProfile('FC100'));
  assert.equal(new Set(aircraftProfiles.map(p => p.id)).size, aircraftProfiles.length);
  for (const { id, label } of aircraftProfiles) {
    const a = aircraftProfile(id);
    assert.equal(a.label, label);
    const saved = JSON.parse(JSON.stringify(a));
    assert.deepEqual(saved, a);
    saved.inertia[0] += 0.1;
    saved.footprint[1] += 0.2;
    saved.control.maxThrust -= 10;
    saved.massLimits[0][1] -= 1;
    const restored = aircraftProfile(saved);
    assert.deepEqual(restored, saved);
    restored.inertia[0] = restored.footprint[1] = restored.control.maxThrust = restored.massLimits[0][1] = 0;
    assert.ok(saved.inertia[0] && saved.footprint[1] && saved.control.maxThrust && saved.massLimits[0][1]);
    assert.deepEqual(aircraftProfile(id), a);
  }
});

test('拒绝未知机型、残缺快照、非有限值与乱序限重表', () => {
  const a = aircraftProfile();
  for (const invalid of ['missing', null, {id:'fc100'}, {...a, version: 2}, {...a, mass: NaN},
    {...a, inertia: [9,0,16]}, {...a, footprint: [2]}, {...a, dragArea: Infinity},
    {...a, hookMass: -1}, {...a, control: {...a.control, thrustTau: -1}}])
    assert.throws(() => aircraftProfile(invalid), RangeError);
  for (const massLimits of [[], [[0,100],[0,90]], [[1,100],[0,90]], [[0,100],[10,NaN]]]) {
    const aircraft = {...a, massLimits};
    assert.throws(() => aircraftProfile(aircraft), RangeError);
    assert.throws(() => checkMass(0,{aircraft}), RangeError);
  }
});

test('Aircraft profiles validate payload limits using their own weight tables', () => {
  const a = aircraftProfile(), b = aircraftProfile('quad35');
  assert.deepEqual([a.mass,a.inertia,a.footprint,a.dragArea,a.hookMass], [94,[9,9,16],[2,2],0.9,1.5]);
  for (const z of [-1,0,2250,4000,4250,4500,4501])
    assert.deepEqual(checkMass(z),checkMass(z,{aircraft:a}));
  near(checkMass(2000).limit,144.95);
  assert.equal(checkMass(0,{aircraft:a,cargo:35}).allowed,true);
  assert.equal(checkMass(0,{aircraft:b,cargo:35}).allowed,false);
  assert.equal(checkMass(0,{aircraft:b,cargo:32.9}).allowed,true);
  near(checkMass(0,{aircraft:b}).total,57.1);
});

test('由快照读取基准、钩重与任意分段，显式 hook 覆盖默认值且只计一次', () => {
  const aircraft = aircraftProfile({...aircraftProfile(), mass:90, hookMass:2,
    massLimits:[[100,130],[300,120],[500,114],[700,110]]});
  const args = {aircraft, cargo:20, rope:1, extra:1};
  assert.deepEqual(checkMass(500,args), {total:114,limit:114,allowed:true,interpolated:false});
  assert.deepEqual(checkMass(600,args), {total:114,limit:112,allowed:false,interpolated:true});
  assert.equal(checkMass(600,{...args, hook:0}).allowed,true);
  assert.equal(checkMass(600,{...args, hook:1}).total,113);
  for (const z of [99,701]) assert.equal(checkMass(z,args).limit,null);
});

test('控制器锁定快照，饱和推力、力矩和执行器滞后使用各自参数', () => {
  for (const id of ['fc100','quad35']) {
    const a = aircraftProfile(id), fc = createController(bodyFor(a),'atti',a);
    const {maxThrust,thrustTau,maxTorque,torqueTau} = a.control;
    a.control.maxThrust = a.control.maxTorque = 1;
    fc.update(dt,{yaw:1},vec(0,0,-5000),vec(),false);
    near(fc.thrust, a.mass*9.81 + (maxThrust-a.mass*9.81)*dt/(thrustTau+dt));
    const yaw = (a.control.yawKp*dt + a.control.yawKd)*a.control.yawRate;
    near(fc.torque.z,-Math.min(yaw,maxTorque)*dt/(torqueTau+dt));
  }
});

test('相同上升阶跃下研究机初始加速更快，两机均可松杆恢复悬停', () => {
  function stepResponse(aircraft) {
    const body = bodyFor(aircraft ?? aircraftProfile()), fc = createController(body,'gps',aircraft);
    let early;
    for (let i=0; i<480*5; i++) {
      const thrust = fc.update(dt,i<480 ? {up:1} : {},vec(),vec(),false);
      body.kick(mul(add(thrust,vec(0,0,-body.mass*9.81)),dt),mul(fc.torque,dt));
      body.drift(dt);
      fc.measure(dt,vec(),vec());
      if (i===47) early = body.v.z;
    }
    assert.ok(norm(body.v)<0.01 && body.p.z>11);
    near(fc.thrust,body.mass*9.81,0.05);
    return early;
  }
  const baseline = stepResponse();
  assert.equal(stepResponse(aircraftProfile()),baseline);
  assert.ok(stepResponse(aircraftProfile('quad35')) > baseline + 0.05);
});

test('同一根 6 m 索吊运 20 kg，静悬总推力与质量接口一致', () => {
  for (const id of ['fc100','quad35']) {
    const aircraft = aircraftProfile(id), drone = bodyFor(aircraft);
    const fc = createController(drone,'gps',aircraft);
    const load = createBody(20 + aircraft.hookMass,vec(4,4,4),vec(0,0,4));
    const cable = createCable(drone.point(vec()),load.point(vec()),{length:6,linearDensity:0.05});
    for (let i=0; i<480*5; i++) {
      const thrust = fc.update(dt,{},vec(),load.v,true);
      drone.kick(mul(add(thrust,vec(0,0,-drone.mass*9.81)),dt),mul(fc.torque,dt));
      load.kick(vec(0,0,-load.mass*9.81*dt),vec());
      const free = drone.v;
      cable.step(dt);
      drone.drift(dt);
      load.drift(dt);
      fc.measure(dt,mul(sub(drone.v,free),drone.mass/dt),vec());
    }
    const {total} = checkMass(0,{aircraft,cargo:20,rope:6*0.05});
    near(fc.thrust,total*9.81,0.05);
    assert.ok(norm(drone.v)<0.01 && norm(load.v)<0.01);
  }
});
