import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRecord} from '../web/core/record.mjs';

const neutral=()=>({east:0,north:0,up:0,yaw:0,release:false});
function mock(end=Infinity){
  let tick=0;
  return {step(){tick++;},snapshot:()=>({time:tick/120,drone:{x:tick,y:0,z:5},
    done:tick===end,grounded:tick<5,phase:tick<5?'地面':'起吊',attached:true,
    tension:tick===11?29:4,swing:tick===21?8:null})};
}
test('同一秒不同渲染间隔的30Hz记录、事件和120Hz极值一致',()=>{
  const a=makeRecord(mock(),{}), b=makeRecord(mock(),{});
  for(let i=0;i<60;i++)a.advance(1/60,neutral);
  for(let i=0;i<7;i++)b.advance(1/7,neutral);
  assert.equal(a.ticks,120);assert.equal(a.samples.length,32);
  assert.equal(a.events[1].time,5/120);assert.equal(a.peaks.tension.drone.x,11);
  assert.equal(a.peaks.swing.drone.x,21);assert.equal(a.controls.length,1);
  assert.deepEqual(a.samples,b.samples);assert.deepEqual(a.peaks,b.peaks);
});
test('回看和逐帧不改动现场，结束后不再推进，场地参数保留副本',()=>{
  const config={pads:[{x:20}]},r=makeRecord(mock(29),config);config.pads[0].x=100;
  r.advance(1,neutral);r.advance(1,neutral);
  assert.equal(r.ticks,29);assert.equal(r.scenario.pads[0].x,20);
  const peak=r.peaks.tension;
  assert.equal(r.adjacent(peak,-1).drone.x,8);assert.equal(r.adjacent(peak,1).drone.x,12);
  assert.equal(r.at(6/120).drone.x,5);assert.equal(r.trail(peak).at(-1).x,11);
  assert.equal(r.latest.drone.x,29);assert.equal(r.samples.at(-1).done,true);
});

test('一帧内轮询断连时，暂停点之后不追赶、不补发旧杆量',()=>{
  const r=makeRecord(mock(),{});
  r.advance(.2,()=>r.ticks===3?null:neutral());
  assert.equal(r.ticks,3);
  assert.equal(r.latest.time,3/120);
  assert.equal(r.controls.length,1);
  r.advance(1/120,()=>({...neutral(),up:1}));
  assert.equal(r.ticks,4);
  assert.equal(r.controls.at(-1).tick,3);
});

test('轨迹保留事件和采样间峰值，回看不泄露后续位置或修改原帧',()=>{
  const r=makeRecord(mock(),{});
  r.advance(1,neutral);
  const path=r.trail(r.latest);
  assert.deepEqual(path.filter(p=>p.keep).map(p=>p.x),[0,5,11,21]);
  assert.ok(path.every((p,i)=>!i||path[i-1].x<p.x));
  assert.deepEqual(r.trail(r.at(8/120)).map(p=>p.x),[0,4,5,8]);
  assert.ok(!r.events[1].drone.keep&&!r.peaks.tension.drone.keep);
});
