import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesReference,referencePath} from '../web/reference.mjs';

const pads=[{id:'A',x:0,y:0,z:10},{id:'B',x:80,y:0,z:12}];
const grid={code:'S2:abc',pads};
const completed={id:'x',task:'auto',result:'完成',terrain:grid.code,pads,route:{kind:'direct'}};

test('仅接受已完成自动任务，且地形和 A/B 完全匹配',()=>{
  assert.equal(matchesReference(completed,grid),true);
  for(const patch of [
    {task:'manual'}, {result:'未完成'}, {result:'失败'}, {error:'损坏'}, {terrain:'other'}, {route:{kind:'none'}},
    {pads:[pads[0],{...pads[1],x:81}]}, {pads:[{...pads[0],z:11},pads[1]]}
  ])assert.equal(matchesReference({...completed,...patch},grid),false);
  assert.equal(matchesReference(completed,{...grid,pads:[pads[1],pads[0]]}),true);
});

test('参考路径只取历史采样中的实飞机位，不使用计划航点',()=>{
  const record={scenario:{route:{waypoints:[{x:999,y:999,z:999}]}},samples:[
    {drone:{x:0,y:0,z:1}},{drone:{x:1,y:.01,z:1}},{drone:{x:2,y:0,z:1}},{drone:{x:3,y:2,z:1}}
  ]};
  const path=referencePath(record,.05);
  assert.deepEqual(path.at(0),record.samples[0].drone);
  assert.deepEqual(path.at(-1),record.samples.at(-1).drone);
  assert.ok(path.every(p=>p.x!==999));
  assert.ok(path.length<record.samples.length);
});

test('明显偏离真实飞行弦线的采样点会被保留',()=>{
  const record={samples:[0,1,2,3,4].map((x,i)=>({drone:{x,y:i===2?3:0,z:10}}))};
  const path=referencePath(record,.1);
  assert.ok(path.some(p=>p.x===2&&p.y===3));
});
