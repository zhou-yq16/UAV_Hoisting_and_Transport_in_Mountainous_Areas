// S2 pre-attached descent diagnostic. Uses the actual solver, no HTTP server.
// Report observations without treating legacy failure behavior as an invariant.
import {execFileSync} from 'node:child_process';
import {geometry} from '../web/core/terrain.mjs';
import {buildTerrain} from '../web/core/pads.mjs';
import {createCoupledFlight} from '../web/core/coupled.mjs';
import {rotate,sub} from '../web/core/rigid.mjs';
import {inspectSite} from '../web/core/rigging.mjs';

const raw=JSON.parse(execFileSync('python',['-B','-c',
  "from backend.terrain import build_window; import json; print(json.dumps(build_window('S2')))"],
  {maxBuffer:10e6}));
const grid=buildTerrain({...raw,...geometry(raw),light:raw.mask},[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
const axes=['x','y','z'];
// Clip the centreline against the box in body coordinates. A 0.01 mm inset
// excludes a hook resting exactly on a face. Finite rope radius is not tested.
function intersects(a,b,h){
  let lo=0,hi=1;
  for(const k of axes){
    const delta=b[k]-a[k];
    if(Math.abs(delta)<1e-12){if(Math.abs(a[k])>h[k])return false;continue;}
    const u=(-h[k]-a[k])/delta,v=(h[k]-a[k])/delta;
    lo=Math.max(lo,Math.min(u,v));hi=Math.min(hi,Math.max(u,v));
    if(lo>hi)return false;
  }
  return true;
}
for(const [kind,bridle] of [['box',false],['beam',false],['beam',true]])for(const segments of [4,8,16]){
  const site=inspectSite(grid,0,0,kind);
  const h={x:site.width/2-1e-5,y:site.depth/2-1e-5,z:site.height/2-1e-5};
  const flight=createCoupledFlight(grid,{kind,bridle,mass:20,length:6,segments,windX:0,windY:0});
  const result={kind,bridle,segments,firstSegmentS:null,firstNodeS:null,failureS:null,error:null};
  let clear=false;
  for(let i=1;i<=12*120;i++){
    const state=flight.step({up:i<=480?-Math.min(i/30,1):i<=540?0:Math.min((i-540)/30,1),mode:'gps',layout:'mode2'});
    if(state.error){result.failureS=state.time;result.error=state.error;break;}
    clear=state.clearance>1;
    const [x,y,z,w]=state.cargoQ;
    const nodes=state.nodes.map(p=>rotate([-x,-y,-z,w],sub(p,state.cargo)));
    if(nodes.some((p,j)=>j>0&&intersects(nodes[j-1],p,h)))result.firstSegmentS??=state.time;
    if(nodes.slice(1,-1).some(p=>axes.every(k=>Math.abs(p[k])<=h[k])))result.firstNodeS??=state.time;
  }
  result.lifted=clear;
  console.log(JSON.stringify(result));
  if(result.firstSegmentS||result.failureS||!clear)process.exitCode=1;
}
