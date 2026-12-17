import {seriesCsv,sessionJson} from '../web/core/export.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('CSV includes sampled positions, measurements and escaped text',()=>{
  const csv=seriesCsv({samples:[{time:0,phase:'起飞,暂停',drone:{x:1,y:2,z:3},cargo:{x:4,y:5,z:6},tension:10}]});
  assert.ok(csv.startsWith('\ufefftime_s,phase,'));
  assert.match(csv,/"起飞,暂停"/);
  assert.match(csv,/0,.*1,2,3,4,5,6/);
});

test('JSON export retains record and serializes terrain patch Map',()=>{
  const data=JSON.parse(sessionJson({record:{samples:[],scenario:{}},grid:{code:'test',patches:new Map([['A',{id:'A'}]]),heights:new Float32Array([0,1])}}));
  assert.equal(data.format,'uav-hoisting-session');
  assert.deepEqual(data.grid.patches,[['A',{id:'A'}]]);
  assert.deepEqual(data.grid.heights,[0,1]);
});
