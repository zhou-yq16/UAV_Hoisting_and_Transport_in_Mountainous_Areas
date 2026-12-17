import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCoupledFlight } from '../web/core/coupled.mjs';
import { aircraftProfile } from '../web/core/aircraft.mjs';
import { makeRecord } from '../web/core/record.mjs';
import { createCable } from '../web/core/cable.mjs';
import { createController } from '../web/core/coupled-control.mjs';
import { createBody, boxInertia, vec, add, sub, mul, dot, cross, norm, rotate, resolveContacts, UP } from '../web/core/rigid.mjs';
import { createHull, land } from '../web/core/rigid-contact.mjs';
import { geometry } from '../web/core/terrain.mjs';
import { buildTerrain } from '../web/core/pads.mjs';
import { createWind } from '../web/core/wind.mjs';

const near = (a,b,tol = 1e-8) => assert.ok(Math.abs(a-b) <= tol, `${a} ≠ ${b} ± ${tol}`);
const legacyVerticalSpeeds=()=>{const a=aircraftProfile();a.control.climbSpeed=2;a.control.descentSpeed=2;return a;};
const grid = (fn = () => 0, step = 10, n = 25) => {
  const g = geometry({n,step});
  const heights = Array.from({length:n*n}, (_,i) => fn(i%n*step-g.halfX,Math.floor(i/n)*step-g.halfY));
  return { ...g, heights, mask: heights.map(() => 1), light: heights.map(() => 1),
    pads: [{id:'A',x:0,y:0,z:fn(0,0)},{id:'B',x:80,y:0,z:fn(80,0)}] };
};
function run(f, seconds, input = {}, until) {
  let a;
  for (let i = 0; i < Math.round(seconds*120); i++) {
    a = f.step(input);
    assert.equal(a.error,'',`t=${a.time} ${a.error}`);
    if (until?.(a) || a.done) break;
  }
  return a;
}

test('A 预挂，端点与 ENU 位姿，快照和输入副本，种子风场可重放', () => {
  const g = grid(), config = { kind:'beam', offset:0.12, loadOffset:-0.1, windX:4, gust:0.3, seed:7, segments:5 };
  const f = createCoupledFlight(g,config), s = f.snapshot();
  assert.deepEqual(s.droneQ,[0,0,0,1]);
  assert.deepEqual(s.cargoQ,s.droneQ);
  assert.deepEqual([s.yaw,s.mode,s.attached,s.grounded,s.tension,s.swing],[0,'gps',true,true,0,0]);
  assert.equal(s.nodes.length,6);
  assert.deepEqual(s.nodes.at(-1),s.hook);
  near(s.nodes[0].x,s.hook.x);
  near(s.nodes[0].z-s.hook.z,6);
  const input = { up:1, mode:'gps', layout:'us' };
  const a = f.step(input), b = structuredClone(a);
  assert.equal(a.time,1/120);
  assert.deepEqual(a.wind,createWind(g,config).sample(a.drone,a.time));
  input.up = 0;
  assert.equal(a.sticks.up,1);
  a.sticks.up = -1; a.nodes[0].z = -1; a.cargoQ[0] = 11; a.wind.x = 0; a.droneOmega.x = 8;
  assert.deepEqual(f.snapshot(),b);
  const replay = createCoupledFlight(g,config);
  replay.step(b.sticks);
  assert.deepEqual(run(f,1,b.sticks),run(replay,1,b.sticks));
});

test('偏心冲量的方向有效逆质量，孤立双刚体的线动量及角动量守恒', () => {
  const a = createBody(8,vec(1,2,3),vec(0,0,4)), b = createBody(4,vec(3,2,1),vec());
  const top = a.point(vec(0.2)), bottom = b.point(vec(0.2,0,0.5));
  const inv = top.invMass(UP);
  top.impulse(mul(UP,-10)); bottom.impulse(mul(UP,10));
  near(dot(top.velocity(),UP),-10*inv);
  near(a.L.y,2); near(b.L.y,-2);
  const linear = body => mul(body.v,body.mass);
  const angular = body => add(body.L,cross(body.p,linear(body)));
  for (let i=0; i<480; i++) { a.drift(1/480); b.drift(1/480); }
  near(norm(add(linear(a),linear(b))),0);
  near(norm(add(angular(a),angular(b))),0);
  near(Math.hypot(...b.q),1);
});

test('静悬总重、索自重差、两端峰值时间，松绳重张紧反拖机体', () => {
  const f = createCoupledFlight(grid(),{aircraft:legacyVerticalSpeeds()});
  run(f,1.3,{up:-1});
  const slack = run(f,1);
  assert.ok(slack.slack > 1 && !slack.taut && slack.bottomTension === 0);
  let peak = 0, previous = slack, transfer = false;
  run(f,3,{up:1},a => {
    for (const key of ['Tension','BottomTension','Swing']) {
      const p = a['peak'+key], t = a['peak'+key+'Time'];
      if (p === null) continue;
      assert.ok(t > previous.time && t <= a.time+1e-12);
      assert.ok(p >= (a[key[0].toLowerCase()+key.slice(1)] ?? 0));
    }
    peak = Math.max(peak,a.peakTension);
    if (a.peakTension > 500 && previous.droneVelocity.z-a.droneVelocity.z > 0.03 &&
        a.cargoVelocity.z-previous.cargoVelocity.z > 0.1) transfer = true;
    previous = a;
  });
  assert.ok(transfer && peak > 600);
  const h = run(f,5);
  near(h.thrust, (94+20+1.5+0.3)*9.81,0.05);
  near(h.bottomTension,21.5*9.81,0.05);
  near(h.tension-h.bottomTension,0.3*9.81,0.01);
  assert.ok(!h.grounded && h.speed < 0.01);
});

test('卸载瞬间推力滞后，飞控恢复空机悬停，货物脱离后只受自身外力', () => {
  const d = createBody(94,vec(9,9,16),vec(0,0,8)), fc = createController(d,'gps');
  const load = createBody(20,vec(4,4,4),vec(0,0,2)), dt = 1/480;
  const cable = createCable(d.point(vec()),load.point(vec()),{length:6});
  function update(attached) {
    const thrust = fc.update(dt,{},vec(),load.v,attached);
    d.kick(mul(add(thrust,vec(0,0,-94*9.81)),dt),mul(fc.torque,dt));
    load.kick(vec(0,0,-load.mass*9.81*dt),vec());
    const free = d.v;
    if (attached) cable.step(dt);
    d.drift(dt); load.drift(dt);
    fc.measure(dt,mul(sub(d.v,free),d.mass/dt),vec());
  }
  for(let i=0; i<2400; i++) update(true);
  near(fc.thrust,(94+20+0.3)*9.81,0.1);
  const before = load.v.z;
  for(let i=0; i<48; i++) update(false);
  assert.ok(d.v.z > 0.08);
  near(load.v.z-before,-0.981);
  for(let i=0; i<2400; i++) update(false);
  near(fc.thrust,94*9.81,0.1); near(d.v.z,0,0.001);
});

test('GPS 机头相对四航向，右转为正，右移和前进按实际姿态解释', () => {
  for (const turn of [0,1,2,-1]) {
    const f = createCoupledFlight(grid());
    run(f,2,{up:1});
    if (turn) run(f,Math.abs(turn),{yaw:Math.sign(turn)});
    const a = run(f,2), yaw = turn*Math.PI/2;
    near(a.yaw,yaw,0.002);
    const forward = vec(Math.sin(yaw),Math.cos(yaw)), right = vec(Math.cos(yaw),-Math.sin(yaw));
    near(norm(sub(rotate(a.droneQ,vec(0,1)),forward)),0,0.002);
    const s = run(f,5,{forward:1,right:1});
    assert.ok(dot(s.droneVelocity,forward)>3 && dot(s.droneVelocity,right)>3);
    near(s.speed,5,0.2);
    near(Math.hypot(...s.droneQ),1);
  }
});

test('侧风 ATTI 回平漂移，GPS 切换从当前位置定点，双模式保持高度', () => {
  const f = createCoupledFlight(grid(),{mode:'atti',windX:6});
  run(f,3,{up:1});
  const start = run(f,5);
  assert.ok(start.drone.x > 5 && start.droneVelocity.x > 1);
  near(rotate(start.droneQ,UP).z,1,1e-4);
  const end = run(f,10,{mode:'gps'});
  assert.equal(end.mode,'gps');
  near(end.drone.x,start.drone.x,0.3); near(end.drone.z,start.drone.z,0.05);
  assert.ok(end.speed < 0.15);
  const tilt = run(f,1,{mode:'atti',right:1});
  assert.ok(rotate(tilt.droneQ,UP).x > 0.2);
  near(rotate(run(f,1).droneQ,UP).z,1,0.001);
});

test('偏心挂载让机体和长梁反向转动，钩点随姿态旋转', () => {
  const f = createCoupledFlight(grid(),{kind:'beam',offset:0.15,loadOffset:0.2});
  let reacted = false;
  const a = run(f,3,{up:1},s => {
    if (s.droneOmega.y > 0.01 && s.cargoOmega.y < -0.01) reacted = true;
  });
  assert.ok(reacted && a.tilted && !a.grounded);
  near(norm(sub(sub(a.nodes[0],a.drone),rotate(a.droneQ,vec(0.15)))),0);
  near(norm(sub(sub(a.hook,a.cargo),rotate(a.cargoQ,vec(0.2,0,1.1)))),0);
  near(norm(sub(a.hookVelocity,add(a.cargoVelocity,cross(a.cargoOmega,sub(a.hook,a.cargo))))),0);
});

const box = {width:1,depth:1,height:1};
function contactFixture(g,position) {
  const b = createBody(20,boxInertia(20,1,1,1),position);
  const scan = createHull(g,b,box,vec());
  let h = scan();
  function advance(count) {
    for (let i=0; i<count; i++) {
      b.kick(vec(0,0,-20*9.81/480),vec());
      resolveContacts(h.contacts);
      b.drift(1/480);
      const next = scan();
      assert.equal(land(b,next,h.grounded),'');
      h = next;
    }
    return h;
  }
  return { b, scan, advance };
}

test('棱角接地、静摩擦止滑、陡坡滑移及平台边缘倾覆', () => {
  const flat = contactFixture(grid(),vec(0,0,0.5));
  flat.b.v = vec(0.6);
  flat.advance(240);
  assert.ok(flat.b.p.x > 0 && flat.b.p.x < 0.1);
  near(norm(flat.b.v),0,1e-4);
  const slope = contactFixture(grid(x => 0.8*x),vec(0,0,0.9));
  slope.advance(120);
  assert.ok(slope.b.v.x < -0.1 && slope.b.omega.y < -0.1);
  const edge = contactFixture(grid(x => x<=0 ? 0 : -3*x,0.25,25),vec(0.35,0,0.5));
  const h = edge.advance(280);
  assert.ok(!h.supported && rotate(edge.b.q,UP).z < 0.5);
});

test('窄凸点位于底面内部，接地速度和穿透深度超限都拒绝', () => {
  const g = grid((x,y) => x===0.25 && y===0.25 ? 0.12 : 0,0.25,17);
  const {b,scan} = contactFixture(g,vec(0,0,0.62));
  const h = scan();
  near(h.clearance,0);
  assert.equal(h.contacts.length,1);
  assert.ok(!h.supported);
  b.v = vec(0,0,-1.26);
  assert.match(land(b,h,false),/碰撞/);
  b.v = vec(0.76,0,0);
  assert.match(land(b,h,false),/碰撞/);
  b.p.z -= 0.03; b.v = vec();
  assert.match(land(b,scan(),true),/碰撞/);
});

test('A 整平区硬着陆记录接地冲击、消除穿透并可重新起吊', () => {
  const g = buildTerrain(grid(),[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const f = createCoupledFlight(g,{groundStart:true});
  const lifted = run(f,8,{up:1},a => a.clearance > 3);
  assert.ok(!lifted.grounded && lifted.clearance > 3);
  const landed = run(f,6,{up:-1},a => a.cargoDamage);
  assert.ok(landed.grounded && landed.attached && !landed.done);
  assert.ok(landed.cargoDamage.downwardSpeed > 1.25);
  assert.ok(landed.cargoDamage.penetration > 0 && landed.clearance >= 0);
  const recovered = run(f,5,{up:1},a => a.clearance > 1);
  assert.ok(!recovered.grounded && recovered.clearance > 1);
  assert.deepEqual(recovered.cargoDamage,landed.cargoDamage);
});

test('高速侧移撞脊、越界、机钩间距不足均冻结上一安全姿态', () => {
  for (const [g, u, pattern] of [[grid(x => x===40 ? 6 : 0,1,241),{right:1},/载荷.*碰撞/],
    [grid(),{forward:1},/越界/],[grid(),{up:-1},/吊钩|主索/]]) {
    const f = createCoupledFlight(g,{kind:'beam'});
    let last = run(f,2,{up:1}), a;
    for (let i=0; i<3600; i++) {
      a = f.step(u);
      if (a.error) break;
      last = a;
    }
    assert.match(a.error,pattern);
    assert.ok(a.clearance>=0 && a.attached && !a.done);
    assert.deepEqual(a.cargo,last.cargo);
    assert.deepEqual(a.drone,last.drone);
    assert.deepEqual(a.nodes,last.nodes);
    assert.deepEqual(f.step({release:true}),a);
  }
});

test('拒绝非法质量、海拔、索长、模式、偏心及无效地形', () => {
  for (const config of [{mass:0},{mass:NaN},{mass:95},{length:1.9},{length:31},{mode:'manual'},
    {offset:NaN},{loadOffset:3},{kind:'unknown'},{segments:1},{windX:9,windY:9}])
    assert.throws(() => createCoupledFlight(grid(),config),RangeError);
  assert.throws(() => createCoupledFlight(grid(() => 4499)),/海拔/);
  const g = grid();
  g.mask.fill(0);
  assert.throws(() => createCoupledFlight(g),/无效/);
});

function deliver(g,config) {
  const f = createCoupledFlight(g,config);
  assert.match(f.step({release:true}).notice,/放在 B/);
  run(f,7,{up:1},a => a.clearance >= 8);
  run(f,1);
  const nearB = run(f,23,{right:1},a => Math.hypot(80-a.cargo.x,a.cargo.y)<=7);
  near(Math.hypot(80-nearB.cargo.x,nearB.cargo.y),7,0.1);
  near(nearB.speed,5,0.2);
  const stopped = run(f,6);
  assert.ok(stopped.speed < 0.5 && stopped.inB && !stopped.grounded);
  const landed = run(f,14,{up:-1},a => a.grounded);
  assert.ok(landed.grounded && landed.inB && landed.speed > 0.15);
  assert.ok(f.step({release:true}).notice);
  const parked = run(f,1.5);
  assert.ok(parked.attached && !parked.done && !parked.tilted && parked.speed < 0.15);
  const end = f.step({release:true});
  assert.ok(end.done && !end.attached && end.grounded && end.inB && !end.error, end.notice);
  assert.deepEqual([end.tension,end.bottomTension,end.swing,end.slack],[null,null,null,null]);
  assert.ok(norm(end.cargoVelocity) < 0.08 && norm(end.cargoOmega) < 0.05);
  assert.deepEqual(f.step({up:1}),end);
  return end;
}

test('平地箱体与侧风长梁，距 B 7 m 松杆，6 s 后下降，停稳重新请求脱钩', () => {
  deliver(grid(),{});
  deliver(grid(),{kind:'beam',windY:5});
  const end = deliver(grid(),{kind:'beam',windY:5,bridle:true});
  assert.deepEqual(end.branches.map(b => b.tension),[null,null]);
});

test('本机 S2 DEM 与整平网格实测', {skip:process.env.COUPLED_S2 !== '1'}, () => {
  const g = JSON.parse(execFileSync('python',['-B','-c',
    "from backend.terrain import build_window; import json; print(json.dumps(build_window('S2')))"],
    {maxBuffer:10e6}));
  const scene = buildTerrain({...g,...geometry(g),light:g.mask},[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  for (const config of [{},{kind:'beam'},{kind:'beam',windY:5},{kind:'beam',windY:5,bridle:true}]) deliver(scene,config);
});

test('单角先着地时保留角速度，四角未落平不得视为整底面支撑', () => {
  const {b,scan} = contactFixture(grid(),vec(0,0,0.5));
  b.q = [0.04,-0.03,0,Math.sqrt(1-0.04**2-0.03**2)];
  b.p.z -= scan().clearance;
  b.v = vec(0,0,-0.6);
  const h = scan();
  assert.equal(h.contacts.length,1);
  assert.ok(h.inB && !h.supported);
  assert.equal(land(b,h,false),'');
  resolveContacts(h.contacts);
  assert.ok(Math.abs(b.omega.x)>0.1 && Math.abs(b.omega.y)>0.1);
});

test('运输中检查机体边缘、越脊载荷碰撞及实时海拔', () => {
  const edge = grid((x,y) => x===40 && y===1 ? 20 : 0,1,241);
  const ridge = grid(x => x===40 ? 26 : 0,1,241);
  for (const [g,length,pattern] of [[edge,6,/机体与地形/],[ridge,30,/载荷与地形碰撞/]]) {
    const f = createCoupledFlight(g,{length});
    run(f,4,{up:1});
    let a;
    for (let i=0; i<1800; i++) { a = f.step({right:1}); if (a.error) break; }
    assert.match(a.error,pattern);
  }
  const f = createCoupledFlight(grid(() => 4490));
  let a;
  for (let i=0; i<480; i++) { a = f.step({up:1}); if (a.error) break; }
  assert.match(a.error,/海拔/);
  assert.ok(a.drone.z<=4500);
});

test('短按拒绝脱钩持久化，耦合飞行在不同画面刷新率下逐帧、逐峰值一致', () => {
  function simulate(fps) {
    const config={kind:'beam',windY:3,seed:77,gust:.23,segments:8};
    const record=makeRecord(createCoupledFlight(grid(),config),{config});
    const input=()=>({mode:record.ticks>=450?'atti':'gps',up:record.ticks<320?1:0,
      yaw:record.ticks>=360?.25:0,forward:record.ticks>=410?.5:0,release:record.ticks===2});
    for(let i=0;i<5*fps;i++)record.advance(1/fps,input);
    assert.equal(record.ticks,600);
    assert.equal(record.latest.error,'');
    const refused=record.events.filter(e=>e.sticks.release&&e.notice);
    assert.equal(refused.length,1);
    assert.equal(refused[0].time,3/120);
    assert.equal(record.at(refused[0].time),refused[0]);
    return record;
  }
  const a=simulate(7), b=simulate(144);
  for(const field of ['samples','controls','events','peaks','latest'])assert.deepEqual(a[field],b[field]);
});

test('双分支仅长梁显式启用，居中静悬分担梁重，独立钩重只计一次', () => {
  for (const config of [{kind:'beam'},{kind:'box',bridle:true}])
    assert.equal(createCoupledFlight(grid(),config).snapshot().branches,undefined);
  for (const [aircraft,empty] of [['fc100',94],['quad35',35]]) {
    const f = createCoupledFlight(grid(),{kind:'beam',bridle:true,aircraft});
    const initial = f.snapshot();
    assert.deepEqual(initial.branches.map(b => b.tension),[0,0]);
    initial.branches[0].nodes[0].x = 42;
    assert.equal(f.snapshot().branches[0].nodes[0].x,0);
    run(f,3,{up:1});
    const a = run(f,6);
    assert.ok(!a.grounded && !a.tilted && a.speed < .01);
    near(a.thrust,(empty+20+1.5+.3)*9.81,.06);
    near(a.bottomTension,(20+1.5)*9.81,.06);
    near(a.branches[0].tension,a.branches[1].tension,.01);
    let vertical = 0;
    for (const [i,{nodes,tension,broken}] of a.branches.entries()) {
      assert.equal(broken,false);
      assert.deepEqual(nodes[0],a.hook);
      assert.deepEqual(nodes[0],a.nodes.at(-1));
      near(norm(sub(nodes[1],add(a.cargo,rotate(a.cargoQ,vec(i?1.2:-1.2,0,.2))))),0);
      const d = sub(nodes[0],nodes[1]);
      vertical += tension*d.z/norm(d);
    }
    near(vertical,20*9.81,.06);
  }
});

test('偏载镜像翻转力矩，单侧先着地时该侧卸载，随后整底面放平', () => {
  for (const sign of [-1,1]) {
    const f = createCoupledFlight(grid(),{kind:'beam',bridle:true,loadOffset:sign*.2});
    const lifted = run(f,3,{up:1});
    assert.ok(sign*lifted.cargoQ[1] < -.05 && !lifted.grounded);
    assert.ok(sign*(lifted.branches[0].tension-lifted.branches[1].tension) > 10);
    run(f,6);
    const index = sign > 0 ? 0 : 1;
    const first = run(f,8,{up:-1},a => a.grounded && a.branches[index].tension === 0);
    assert.ok(first.grounded && first.tilted && first.clearance >= 0);
    assert.ok(first.branches[1-index].tension > 50 && !first.branches[index].broken);
    assert.ok(sign*first.cargoOmega.y > 0);
    run(f,.8,{up:-1});
    const parked = run(f,1);
    assert.ok(parked.grounded && !parked.tilted);
  }
});

test('开局下降，钩落到梁面、分支松弛、主索触地后可重新起吊', () => {
  const f = createCoupledFlight(grid(),{kind:'beam',bridle:true,aircraft:legacyVerticalSpeeds()});
  let ground = false, cargo = false, branch = false;
  const down = run(f,4,{up:-.5},a => {
    ground ||= a.contactState.ground;
    cargo ||= a.contactState.cargo;
    branch ||= a.contactState.branch && a.contactState.self;
  });
  assert.ok(ground && cargo && branch && down.grounded && !down.taut);
  assert.ok(down.hook.z >= .4 && down.hook.z < .5);
  assert.deepEqual(down.branches.map(b => b.tension),[0,0]);
  const up = run(f,5,{up:1});
  assert.ok(!up.grounded && up.clearance > 3 && !up.contactState.ground);
  assert.ok(up.branches.every(b => b.tension > 0));
});

test('地面预挂保留非零松绳，下降杆不推动地面机体，升杆后逐渐张紧', () => {
  for (const kind of ['box','beam']) {
    const flight=createCoupledFlight(grid(),{kind,bridle:kind==='beam',groundStart:true});
    const start=flight.snapshot();
    assert.ok(start.droneGrounded&&start.grounded&&!start.taut);
    near(start.agl,.15);
    assert.ok(start.nodes.slice(1,-1).some(p=>p.z<.01));
    assert.deepEqual(run(flight,.6,{up:-1,right:1}).drone,start.drone);
    const ascending=run(flight,1,{up:1});
    assert.ok(!ascending.droneGrounded&&ascending.grounded&&!ascending.taut);
    const lifted=run(flight,12,{up:1},a=>a.clearance>1);
    assert.ok(lifted.clearance>1&&lifted.taut);
  }
});

test('主索和双分支断裂后持续求解，记录下落与撞地两个时刻', () => {
  for (const config of [{breakForce:150,breakDelay:3.2},{kind:'beam',bridle:true,branchBreakForce:130,breakDelay:2.6}]) {
    const flight=createCoupledFlight(grid(),{groundStart:true,aircraft:legacyVerticalSpeeds(),...config});
    const record=makeRecord(flight,{config});
    let first;
    for(let i=0;i<1800&&!record.latest.done&&!record.latest.error;i++){
      const frame=record.advance(1/120,()=>({up:1}));
      if(frame.rupture&&!first)first=frame;
    }
    assert.ok(first&&first.clearance>3&&!first.done&&!first.error);
    assert.equal(first.phase,'断裂后载荷下落');
    assert.equal(first.attached,false);
    assert.ok(first.rupture.time<=first.time&&first.rupture.time>=first.time-1/120);
    assert.ok(first.ropeVisible);
    if(config.breakForce)assert.equal(first.breakIndex,first.rupture.index);
    else assert.ok(first.branches.every(branch=>branch.broken));
    const end=record.latest;
    assert.ok(end.done&&end.grounded&&end.impact.time>first.time+.5);
    assert.equal(end.error,'断裂后载荷撞地');
    assert.ok(end.impact.speed>3&&Math.abs(end.clearance)<.001);
    assert.ok(record.samples.some(frame=>frame.time>first.time+.3&&frame.cargoVelocity.z<0));
    assert.ok(record.events.some(frame=>frame.rupture&&!frame.done));
    assert.equal(record.events.at(-1),end);
    assert.deepEqual(flight.step({release:true}),end);
  }
});

test('自由转钩不传扭，锁定转钩后偏航带动双分支长梁', () => {
  for (const swivel of [true,false]) {
    const f = createCoupledFlight(grid(),{kind:'beam',bridle:true,swivel});
    run(f,2,{up:1});
    const a = run(f,1,{yaw:1});
    if (swivel) assert.deepEqual([a.twist,a.torque],[0,0]);
    else assert.ok(a.twist < -1 && a.torque < 0 && a.cargoOmega.z < -.005);
  }
});

test('同一路径仅开启植被碰撞时拦截树冠，保留上一安全帧', () => {
  const g = grid();
  for (const forestCollision of [false,true]) {
    const f = createCoupledFlight(g,{kind:'beam',bridle:true,forestCollision,
      forestVersion:1,forestDensity:2,forestSeed:23});
    let a = run(f,2,{up:1}), last;
    for (let i=0;i<13*120 && !a.error;i++) {
      last = a;
      a = f.step({right:1});
    }
    if (forestCollision) {
      assert.match(a.error,/植被碰撞/);
      assert.deepEqual(a.cargo,last.cargo);
      assert.deepEqual(a.branches,last.branches);
    } else assert.ok(!a.error && a.cargo.x > 45);
  }
});
