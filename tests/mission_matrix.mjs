// Real DEM integration matrix. Run the local server before starting this test.
import {strict as assert} from 'node:assert';
import {createCoupledFlight} from '../web/core/coupled.mjs';
import {makeRecord} from '../web/core/record.mjs';
import {prepare} from '../web/render.mjs';
import {buildTerrain} from '../web/core/pads.mjs';

const port=Number(process.argv[2]||8765);
const allCodes=['V1','V2','R1','R2','B1','B2','S1','S2'];
const codes=process.argv.length>3?process.argv.slice(3):allCodes;
assert.ok(codes.every(code=>allCodes.includes(code)), 'unknown DEM preset');
const winds=[{windY:0,gust:0},{windY:3,gust:0},{windY:3,gust:.4}];
const failed=[];
for(const code of codes){
  const response=await fetch(`http://127.0.0.1:${port}/api/terrain?code=${code}`);
  assert.ok(response.ok,code);
  const grid=buildTerrain(prepare(await response.json()),[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
  const [a,b]=grid.pads;
  for(const kind of ['box','beam'])for(const wind of winds){
    const config={kind,groundStart:true,bridle:kind==='beam',...wind,seed:42,terrainWind:true,length:6,mass:20};
    const record=makeRecord(createCoupledFlight(grid,config),{config,pads:grid.pads});
    const fly=(axes,seconds,until=()=>false)=>{
      for(let i=0;i<seconds*120&&!record.latest.error&&!until(record.latest);i++){
        record.advance(1/120,()=>axes);
      }
    };
    // Fixed pilot exercise with extra clearance for the two steep valleys.
    fly({up:1},55,f=>f.cargo.z>Math.max(a.z,b.z)+12);
    fly({},1);
    fly({right:1},24,f=>f.drone.x>=73);
    fly({},10);
    fly({up:-.85},90,f=>f.grounded);
    fly({},2);
    fly({release:true},1/120);
    const f=record.latest;
    const result={code,kind,...wind,duration:f.time.toFixed(2),result:f.error||f.notice||f.phase,
      peakN:record.peaks.tension.tension.toFixed(2),swingDeg:record.peaks.swing.swing.toFixed(2)};
    if(!f.done||f.error||f.attached||!f.inB||!f.grounded||f.tilted)failed.push(result);
    console.log(JSON.stringify(result));
  }
}
assert.deepEqual(failed,[]);
console.log(`PASS: ${codes.length*6}/${codes.length*6} real-terrain deliveries`);
