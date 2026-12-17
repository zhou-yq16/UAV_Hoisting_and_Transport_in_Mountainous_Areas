import test from 'node:test';
import assert from 'node:assert/strict';
import { geometry } from '../web/core/terrain.mjs';
import { buildTerrain } from '../web/core/pads.mjs';
import { createCoupledFlight } from '../web/core/coupled.mjs';
import { planRoute, MAX_AGL } from '../web/core/route-plan.mjs';
import { autoMission } from '../web/core/auto-mission.mjs';
import { makeRecord, restoreRecord } from '../web/core/record.mjs';

function fixture(height=()=>0,config={}) {
  const step=5,n=49,dims=geometry({n,step});
  const heights=Array.from({length:n*n},(_,i)=>height(i%n*step-dims.halfX,Math.floor(i/n)*step-dims.halfY));
  const grid=buildTerrain({...dims,heights,mask:heights.map(()=>1),light:heights.map(()=>1),source:'synthetic'},
    [{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const settings={kind:'box',mass:20,length:6,groundStart:true,...config};
  const flight=createCoupledFlight(grid,settings);
  const route=planRoute(grid,settings,flight.snapshot().drone);
  const mission=autoMission(flight,route,settings);
  const record=makeRecord(mission,{modelVersion:'auto',route,config:settings,pads:grid.pads});
  return {route,mission,record,settings};
}

function runToEnd(record,mission,maxSeconds=360) {
  let elapsed=0;
  while(elapsed<maxSeconds&&!record.latest.done&&!record.latest.error){
    record.advance(1,mission.command);elapsed++;
  }
  return record.latest;
}

test('偏好 AGL 很低时仍按吊运净空自动抬高，且路线低于 120 m AGL',()=>{
  const {route}=fixture(undefined,{cruiseRise:5});
  assert.equal(route.kind,'direct');
  assert.ok(route.maxAgl>5);
  assert.ok(route.maxAgl<=MAX_AGL);
  assert.ok(route.waypoints.every(p=>p.agl<=MAX_AGL));
});

test('地面自动起吊先对正再收索，较快张紧并安全交付',()=>{
  const {route,mission,record,settings}=fixture();
  assert.equal(route.kind,'direct');
  assert.equal(mission.snapshot().auto.stage,'prelift');
  const state=runToEnd(record,mission);
  assert.equal(state.error,'');
  assert.ok(state.done&&state.inB&&state.grounded&&!state.attached);
  assert.ok(!state.cargoDamage);
  const stages=[...new Set(record.events.map(e=>e.auto?.stage).filter(Boolean))];
  assert.deepEqual(stages,['prelift','align','tension','lift','cruise','lower','settle','release']);
  assert.ok(record.peaks.tension.tension<=2*settings.mass*9.81);
  assert.ok(record.peaks.swing.swing<=15);
  const tensionStage=record.events.find(e=>e.auto?.stage==='tension');
  const liftStage=record.events.find(e=>e.auto?.stage==='lift');
  assert.ok(liftStage.time-tensionStage.time<15,'张紧阶段不应花几十秒缓慢收索');
  assert.ok(record.samples.some(f=>f.auto?.stage==='lift'&&f.droneVelocity.z>.8),'起吊上升速度应明显高于 0.4 m/s');
  assert.ok(record.samples.some(f=>f.auto?.stage==='cruise'&&Math.hypot(f.droneVelocity.x,f.droneVelocity.y)>2.5));
  assert.ok(record.samples.some(f=>f.taut&&Number.isFinite(f.swingRate)));
  const archive=restoreRecord(JSON.parse(JSON.stringify(record)));
  assert.deepEqual(archive.scenario.route,route);
  assert.equal(archive.at(state.time).phase,'交付完成');
});

test('轻载自动张紧按质量降速并保持 2W 峰值限值',()=>{
  const {route,mission,record,settings}=fixture(undefined,{mass:5});
  assert.equal(route.kind,'direct');
  const state=runToEnd(record,mission);
  assert.equal(state.error,'');
  assert.ok(state.done&&state.inB);
  assert.ok(record.peaks.tension.tension<=2*settings.mass*9.81);
  assert.ok(record.peaks.tension.tension/(settings.mass*9.81)>1.5,'张紧仍应具有有效作业速度');
});
test('陡坡巡航按垂直爬升能力限速并保持载荷净空',()=>{
  const {route,mission,record,settings}=fixture((x)=>.8*x,{cruiseRise:20});
  assert.equal(route.kind,'direct');
  assert.ok(route.maxAgl<30);
  const state=runToEnd(record,mission,180);
  assert.equal(state.error,'',JSON.stringify({time:state.time,stage:state.auto?.stage,drone:state.drone,cargo:state.cargo,clearance:state.clearance,damage:state.cargoDamage,contact:state.contactState}));
  assert.ok(state.done&&state.inB);
  assert.ok(Math.max(...record.samples.map(f=>f.agl))<40);
  assert.ok(record.peaks.tension.tension<=2*settings.mass*9.81);
  assert.ok(record.peaks.swing.swing<=15);
});

test('直线路径遇到高脊时搜索安全绕行路线',()=>{
  const ridge=(x,y)=>Math.abs(x-40)<=5&&Math.abs(y)<=20?115:0;
  const {route}=fixture(ridge,{kind:'beam',bridle:true,windY:2,cruiseRise:20});
  assert.equal(route.kind,'detour');
  assert.ok(route.examined>0);
  assert.ok(route.maxAgl<=MAX_AGL);
});

test('12 m/s 强风下自动吊运继续纠偏并推进航点',()=>{
  const {route,mission,record,settings}=fixture(undefined,{wind:12,windX:12,gust:.12,seed:42});
  assert.equal(route.kind,'direct');
  record.advance(60,mission.command);
  const state=record.latest;
  assert.equal(state.error,'');
  assert.equal(state.auto.stage,'cruise');
  assert.ok(state.drone.x>10,JSON.stringify({x:state.drone.x,waypoint:state.auto.waypoint}));
  assert.ok(state.auto.waypoint>1,'未推进航点：'+state.auto.waypoint);
  assert.ok(state.auto.dangerous,'超限摆角应标记危险工况并继续任务');
  assert.ok(record.peaks.tension.tension<=2*settings.mass*9.81);
});

test('30 m 长索可安全吊运、稳载和交付',()=>{
  const {route,mission,record,settings}=fixture(undefined,{length:30});
  assert.ok(['direct','detour'].includes(route.kind));
  const state=runToEnd(record,mission,180);
  assert.equal(state.error,'');
  assert.ok(state.done&&state.inB&&!state.attached);
  assert.ok(record.peaks.tension.tension<=2*settings.mass*9.81);
  assert.ok(record.peaks.swing.swing<=15);
});

test('120 m 偏好高度不因控制器限幅导致起吊超时',()=>{
  const {route,mission,record,settings}=fixture(undefined,{cruiseRise:120});
  assert.equal(route.kind,'direct');
  const state=runToEnd(record,mission,240);
  assert.equal(state.error,'');
  assert.ok(state.done&&state.inB);
  assert.ok(record.samples.every(f=>f.agl<=MAX_AGL+.3));
});

test('高脊路线按沿途净空规划，不把地形绝对高差误作 AGL 超限',()=>{
  const wall=x=>Math.abs(x-40)<=5?115:0;
  const {route}=fixture(wall);
  assert.ok(['direct','detour'].includes(route.kind));
  assert.ok(route.maxAgl<=MAX_AGL);
  assert.ok(route.waypoints.some(p=>p.z>100));
});
