import {listFlights,loadFlight} from './history.mjs';

const EPS=1e-6;
function padsById(pads=[]){return new Map(pads.map(p=>[p.id,p]));}
function samePad(a,b){return !!a&&!!b&&['x','y','z'].every(k=>Number.isFinite(a[k])&&Number.isFinite(b[k])&&Math.abs(a[k]-b[k])<=EPS);}

export function matchesReference(row,grid){
  if(!row||row.error||row.task!=='auto'||row.result!=='完成'||row.route?.kind==='none')return false;
  if(!grid||row.terrain!==grid.code)return false;
  const current=padsById(grid.pads),saved=padsById(row.pads);
  return ['A','B'].every(id=>samePad(current.get(id),saved.get(id)));
}

function perpendicular2(p,a,b){
  const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,den=dx*dx+dy*dy+dz*dz;
  if(!den)return (p.x-a.x)**2+(p.y-a.y)**2+(p.z-a.z)**2;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy+(p.z-a.z)*dz)/den));
  return (p.x-a.x-t*dx)**2+(p.y-a.y-t*dy)**2+(p.z-a.z-t*dz)**2;
}

export function referencePath(record,tolerance=.08){
  const samples=record?.samples;
  if(!samples?.length)return [];
  const points=samples.map(row=>row.drone).filter(p=>p&&[p.x,p.y,p.z].every(Number.isFinite));
  if(points.length<3||!(tolerance>0))return points;
  const keep=new Uint8Array(points.length);keep[0]=keep[points.length-1]=1;
  const stack=[[0,points.length-1]],limit=tolerance*tolerance;
  while(stack.length){
    const [a,b]=stack.pop();let best=limit,index=-1;
    for(let i=a+1;i<b;i++){
      const d=perpendicular2(points[i],points[a],points[b]);
      if(d>best){best=d;index=i;}
    }
    if(index>=0){keep[index]=1;stack.push([a,index],[index,b]);}
  }
  return points.filter((_,i)=>keep[i]);
}

export async function referenceCandidates(grid){
  return (await listFlights()).filter(row=>matchesReference(row,grid));
}

export async function loadReference(id,grid,progress=()=>{}){
  const {record,grid:savedGrid}=await loadFlight(id,progress);
  const row={task:record.scenario.config.task,result:record.latest.done&&!record.latest.error?'完成':'未完成',
    route:record.scenario.route,terrain:savedGrid.code,pads:savedGrid.pads};
  if(!matchesReference(row,grid))throw Error('该历史实飞与当前地形或 A/B 场地不匹配');
  return {record,path:referencePath(record)};
}

function label(row){
  const date=new Date(row.savedAt),stamp=Number.isFinite(date.getTime())?date.toLocaleString():'历史记录';
  return `${stamp} · ${row.route?.kind==='detour'?'自动绕行':'自动直达'} · ${row.duration.toFixed(1)} s`;
}

export function installReference({getGrid,redraw=()=>{},message=()=>{}}){
  const enabled=document.getElementById('referenceEnabled'),select=document.getElementById('referenceFlight');
  const controls=['referenceLabel','referenceFlight','referenceRefresh','referenceClear'].map(id=>document.getElementById(id));
  if(!enabled||!select)throw Error('缺少历史实飞参考控件');
  let path=[],token=0,visible=true;
  function clear(){token++;path=[];enabled.checked=false;enabled.disabled=true;select.value='';select.disabled=!visible||select.options.length<=1;redraw();}
  function setVisible(value){visible=!!value;for(const el of controls)if(el)el.hidden=!visible;if(!visible){clear();select.disabled=true;}else{enabled.disabled=!select.value;select.disabled=select.options.length<=1;}}
  async function refresh(){
    const mine=++token,grid=getGrid();path=[];enabled.checked=false;enabled.disabled=!visible;select.disabled=true;
    select.replaceChildren(new Option('选择已完成自动任务',''));
    if(!visible||!grid?.pads?.some(p=>p.id==='A')||!grid.pads.some(p=>p.id==='B')){redraw();return;}
    try{
      const rows=await referenceCandidates(grid);if(mine!==token)return;
      for(const row of rows)select.add(new Option(label(row),row.id));
      select.disabled=!rows.length;enabled.disabled=!rows.length;message(rows.length?`找到 ${rows.length} 条匹配的自动实飞记录`:'没有与当前地形和 A/B 匹配的已完成自动实飞记录');
    }catch(e){if(mine===token)message(e.message,true);}
    redraw();
  }
  async function load(){
    const id=select.value,grid=getGrid();path=[];enabled.checked=false;redraw();
    if(!id){enabled.disabled=!visible;return;}
    const mine=++token;select.disabled=enabled.disabled=true;message('正在读取参考实飞…');
    try{
      const loaded=await loadReference(id,grid,text=>message(text));if(mine!==token)return;
      path=loaded.path;enabled.checked=true;message(`已载入参考实飞 · ${path.length} 个轨迹点`);
    }catch(e){if(mine===token){select.value='';message(e.message,true);}}
    finally{if(mine===token){select.disabled=false;enabled.disabled=false;redraw();}}
  }
  select.onchange=load;
  enabled.onchange=()=>redraw();
  return {refresh,clear,setVisible,get path(){return visible&&enabled.checked?path:[];},get selected(){return select.value;}};
}
