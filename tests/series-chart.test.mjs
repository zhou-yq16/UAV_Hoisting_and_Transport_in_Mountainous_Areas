import {drawSeriesChart} from '../web/series-chart.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('series chart draws three metrics and replay cursor using bounded canvas resolution',()=>{
  const calls=[];const ctx=new Proxy({}, {get:(o,k)=>o[k]??((...a)=>calls.push([k,...a])),set:(o,k,v)=>(o[k]=v,true)});
  globalThis.window={devicePixelRatio:3};
  const canvas={clientWidth:800,clientHeight:156,width:0,height:0,getContext:()=>ctx};
  const frame=(time,tension,swing,agl)=>({time,tension,swing,agl});
  const record={samples:[frame(0,0,0,0),frame(1,20,18,30)],latest:{time:1},peaks:{tension:frame(.5,22,10,20)}};
  drawSeriesChart(canvas,record,.5);
  assert.equal(canvas.width,1600);
  assert.ok(calls.filter(call=>call[0]==='stroke').length>=4);
  assert.ok(calls.some(call=>call[0]==='arc'));
  delete globalThis.window;
});
