import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRecord,restoreRecord} from '../web/core/record.mjs';
import {prepare} from '../web/render.mjs';
import {buildTerrain} from '../web/core/pads.mjs';
import {createCoupledFlight} from '../web/core/coupled.mjs';

const p={x:1,y:0,z:5};
const axes={forward:0,right:0,up:0,yaw:0,release:false,mode:'gps',layout:'us'};
const scenario={config:{kind:'box',mass:20,length:6}};
function fixture(){
  let tick=0;
  return {snapshot:()=>({drone:p,cargo:p,hook:p,phase:'起吊',time:tick/120,
    tension:tick,bottomTension:tick+1,swing:tick===5?2:0,
    ...(tick===3?{peakTension:90,peakTensionTime:10/480,peakBottomTension:88,
      peakBottomTensionTime:11/480,peakSwing:20,peakSwingTime:9/480}:{})}),step(){tick++;}};
}
const wire=record=>JSON.parse(JSON.stringify(record));

test('输入逐项去重，短子步极值定位、帧末读数与离采样末帧独立保存',()=>{
  const record=makeRecord(fixture(),scenario),input={...axes};
  const step=()=>record.advance(1/120,()=>input);
  step();step();
  for(const key in axes){input[key]=({layout:'jp',mode:'atti',release:true})[key]??1;step();}
  assert.deepEqual(record.controls.map(c=>c.tick),[0,2,3,4,5,6,7,8]);
  const replay=restoreRecord(wire(record));
  assert.equal(record.readOnly,false);assert.equal(replay.readOnly,true);
  assert.deepEqual(replay.controls,record.controls);
  assert.equal(replay.peaks.tension.tension,90);assert.equal(replay.peaks.tension.tickValue,3);
  assert.equal(replay.peaks.tension.time,10/480);assert.equal(replay.peaks.bottomTension.time,11/480);
  assert.equal(replay.peaks.swing.swing,20);assert.equal(replay.peaks.swing.time,9/480);
  assert.equal(replay.adjacent(replay.peaks.swing,1).time,4/120);
  assert.equal(replay.at(3).time,9/120);
  assert.equal(replay.adjacent(replay.latest,-1).time,8/120);
  assert.throws(()=>replay.advance(1,()=>input),/只读/);
  assert.throws(()=>{replay.latest.drone.x=9;},TypeError);
});

test('旧字段保留，缺项不可用，拒绝未知版本、损坏时序',()=>{
  const old={time:0,drone:p,cargo:p,hook:p,tension:3,phase:'起吊'};
  const data={formatVersion:1,modelVersion:'P2',scenario,samples:[old],events:[old],ticks:0,latest:old,controls:[]};
  const record=restoreRecord(wire(data));
  assert.equal(record.latest.bottomTension,null);assert.equal(record.latest.nodes,null);
  assert.ok(record.unavailable.includes('droneQ'));assert.equal(record.latest.tension,3);
  assert.throws(()=>restoreRecord({...data,formatVersion:7}),/不兼容/);
  assert.throws(()=>restoreRecord(wire({...data,samples:[old,old]})),/时间序列/);
});

test('耦合求解器快照中的位姿、分段索、分端张力、风与事件均可重开',()=>{
  const grid=buildTerrain(prepare({n:11,step:30,mask:Array(121).fill(1),heights:Array(121).fill(0),
    source:'synthetic'}),[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const record=makeRecord(createCoupledFlight(grid,scenario.config),scenario);
  record.advance(.5,()=>({...axes,up:1}));
  const replay=restoreRecord(wire(record));
  assert.equal(replay.ticks,60);assert.ok(replay.latest.nodes.length>2);
  for(const key of ['nodes','droneQ','cargoQ','droneOmega','cargoOmega','bottomTension','tension','wind','sticks']){
    assert.notEqual(replay.latest[key],null);assert.deepEqual(replay.latest[key],wire(record.latest[key]));
  }
  assert.equal(replay.events.length,record.events.length);
  assert.equal(replay.peaks.bottomTension.bottomTension,record.peaks.bottomTension.bottomTension);
});
