import {mountMission} from './mission.mjs';
import { createAtlas, terrainName } from './atlas.mjs';
import { inspectSite, attachRope } from './core/rigging.mjs';
import { surface, profile, checkMass } from './core/terrain.mjs';
import { runBenchmarks } from './core/physics.mjs';
import { render, prepare, ramp } from './render.mjs';
import { createWind } from './core/wind.mjs';

const $ = id=>document.getElementById(id);
const icons={history:'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',pulse:'M2 12h5l3-9 4 18 3-9h5',layers:'m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  cube:'M12 2 2 7v10l10 5 10-5V7L12 2ZM2 7l10 5 10-5M12 12v10',map:'m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2V5ZM9 3v16m6-14v16',
  plus:'M4 12h16M12 4v16',minus:'M4 12h16',reset:'M3 9V3m0 6h6M3 9a9 9 0 1 1 0 7',close:'M5 5l14 14M19 5 5 19',
  info:'M12 22a10 10 0 1 0 0-20 10 10 0 1 0 0 20ZM12 11v6m0-10v.3',pin:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 0-6 0 3 3 0 1 0 6 0Z'};
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[el.dataset.icon]}"/></svg>`;
const names={custom:'祁连山 · 自定义选区',flat:'测试面 · 平地',slope:'测试面 · 斜坡',valley:'测试面 · 谷地',ridge:'测试面 · 突脊'};
const initial=()=>({yaw:-.35,pitch:.63,zoom:1,exag:1,contours:$('contours').checked,panX:0,panY:0});
const map=$('map'), chart=$('chart'), cache=new Map();
let base, grid, point, camera, view=initial(), activeLoad=0, geoRequest=0;
const PROFILE_WIND_ALTITUDE_STEP=250;
$('ramp').style.background=ramp;
async function get(url){
  const r=await fetch(url), data=await r.json();
  if(!r.ok) throw Error(data.error);
  return data;
}
function loadGrid(code,bounds){
  const query=new URLSearchParams({code,...bounds}).toString();
  if(cache.has(query))return cache.get(query);
  if(cache.size>=16)cache.delete(cache.keys().next().value);
  const task=get('/api/terrain?'+query).then(g=>{
    if(!surface(g,0,0))throw Error('选区中心缺少完整的地形单元，请移动选区。');
    return prepare({...g,query});
  }).catch(e=>{if(cache.get(query)===task)cache.delete(query);throw e;});
  cache.set(query,task);return task;
}
function inspect(){
  const pad=grid.pads?.find(p=>Math.max(Math.abs(p.x-point.x),Math.abs(p.y-point.y))<=15);
  $('siteStatus').textContent=pad?`${pad.id} · 已模拟整平`:'选点后自动整平';
  $('siteGap').textContent=pad?`原坡度 ${surface(base,point.x,point.y).slope.toFixed(2)}° · 现为 0°`:'30 × 30 m 水平场地';
}
function siteReport(){
  const kind=mission.kind;
  const site=point&&inspectSite(base,point.x,point.y,kind);
  if(!site)return '<p>请先选择采样点。</p>';
  let hook='';
  if(site.allowed){
    const rope=attachRope(site,{...site.hook,z:site.hook.z+3},3);
    hook=`<dt>吊点数</dt><dd>${site.eyes.length}</dd><dt>挂钩高程</dt><dd>${site.hook.z.toFixed(3)} m</dd><dt>上端位于钩上方 3 m</dt><dd>3 m 主索${rope.state==='taut'?'刚好绷直':'松弛'}</dd>`;
  }
  return `<h3>${kind==='box'?'箱型 · 顶部单吊点':'长条型 · 东西向双吊点'}　${site.allowed?'允许仿真放置':'拒绝放置'}</h3>
    <p>${site.reason}。${site.allowed?'':'未生成挂接初态。'}</p>
    ${site.bottom===null?'':`<dl><dt>长 × 宽 × 高</dt><dd>${site.width} × ${site.depth} × ${site.height} m</dd>
    <dt>不穿地的最低底面高程</dt><dd>${site.bottom.toFixed(3)} m</dd><dt>相对中心点上移</dt><dd>${site.lift.toFixed(3)} m</dd>
    <dt>最大间隙 / 示例限值</dt><dd>${(site.gap*100).toFixed(2)} / ${site.maxGap*100} cm</dd>${hook}</dl>`}
    <p>按水平底面覆盖范围内的最高点放置。示例限值仅用于仿真初始化。30 m DEM 无法判断真实场地能否支承载荷。</p>`;
}
$('siteDetail').onclick=()=>modal('临时整平场地',`<p>先单击地形，再选“设为起点”或“设为终点”。平台以原地面中心高程为标高，边长 30 m，外围用 15 m 过渡带衔接山坡。两处过渡带不能重叠。</p>
<p>整平仅作用于当前任务。进入“吊运仿真”可定位、删除场地或恢复原地形。平台改变采样、剖面和碰撞计算，不表示现场施工可行。</p><h3>原始坡面基准 · 仅用于对照</h3>${siteReport()}`);
const geoText=({lon,lat})=>`${lon.toFixed(5)}° E, ${lat.toFixed(5)}° N`;
function placeMarker(){
  const marker=$('marker');
  if(!point||!camera){marker.hidden=true;return;}
  const pos=camera.locate(point);
  marker.hidden=!pos.visible;
  $('center').textContent=pos.visible?'回到中心':'定位采样点';
  marker.style.left=`${pos.x}px`; marker.style.top=`${pos.y}px`;
  marker.firstElementChild.textContent=`${point.z.toFixed(1)} m`;
}
let noticeTimer;
async function sample(x,y){
  if(!grid)return;
  const p=surface(grid,x,y);
  clearTimeout(noticeTimer);
  if(!p){
    $('notice').hidden=false;$('notice').textContent='此处超出有效地形，已保留原采样点。';
    noticeTimer=setTimeout(()=>{$('notice').hidden=true;},2200);return;
  }
  $('notice').hidden=true;
  point=p;inspect();mission.sampled();
  const seq=++geoRequest;
  $('height').textContent=`${p.z.toFixed(2)} m`;
  $('slope').textContent=`${p.slope.toFixed(2)}°`;
  $('xy').textContent=`X  ${x.toFixed(1)} m　 Y  ${y.toFixed(1)} m`;
  placeMarker(); drawProfile();
  $('geo').textContent=grid.center_check?'…':'合成局部坐标';
  if(grid.center_check){
    try{
      const geo=x===0&&y===0?grid:await get(`/api/geo?${grid.query}&x=${x}&y=${y}`);
      if(seq===geoRequest)$('geo').textContent=geoText(geo);
    } catch{if(seq===geoRequest)$('geo').textContent='转换失败';}
  }
}
function drawProfile(){
  if(!point||!chart.clientWidth)return;
  const w=chart.clientWidth,h=chart.clientHeight;
  chart.width=2*w; chart.height=2*h;
  const c=chart.getContext('2d'); c.scale(2,2);
  const data=profile(grid,point.y),valid=data.filter(Boolean).map(p=>p.z);
  if(!valid.length)return;
  const overlay=mission.profileWind();
  const {config:windConfig,time=0,density=1}=overlay??{};
  const windColor='#14659b';
  const legend=$('profileWindLegend');
  const legendKey=windConfig?'absolute-250m':'';
  if(legend.dataset.levels!==legendKey){
    legend.dataset.levels=legendKey;
    legend.replaceChildren();
    if(windConfig){
      const chip=document.createElement('span');
      chip.textContent=`绝对海拔 · 每 ${PROFILE_WIND_ALTITUDE_STEP} m`;
      chip.style.color=windColor;
      legend.append(chip);
    }
    chart.setAttribute('aria-label',windConfig?`东西向剖面图，风场按绝对海拔每 ${PROFILE_WIND_ALTITUDE_STEP} 米采样，点击选择位置`:'东西向剖面图，点击选择位置');
  }
  const lo=Math.floor(Math.min(...valid)/PROFILE_WIND_ALTITUDE_STEP)*PROFILE_WIND_ALTITUDE_STEP;
  const terrainTop=Math.ceil(Math.max(...valid)/PROFILE_WIND_ALTITUDE_STEP)*PROFILE_WIND_ALTITUDE_STEP;
  const hi=Math.max(lo+PROFILE_WIND_ALTITUDE_STEP,terrainTop+PROFILE_WIND_ALTITUDE_STEP);
  const half=grid.halfX;
  const X=x=>42+(w-54)*(x+half)/(2*half),Y=z=>9+(h-34)*(hi-z)/(hi-lo);
  c.fillStyle='#667b76';c.font='11px Arial';c.textAlign='right';
  for(const z of [lo,(lo+hi)/2,hi]){
    c.fillText(z.toFixed(hi-lo<2?1:0),34,Y(z)+4);c.strokeStyle='#dbe5e2';c.setLineDash([3,3]);
    c.beginPath();c.moveTo(42,Y(z));c.lineTo(w-12,Y(z));c.stroke();
  }
  c.setLineDash([]); c.textAlign='left';c.fillText('0',42,h-3);c.textAlign='center';
  for(const x of (w>400?[-half/2,0,half/2]:[0])) c.fillText(((x+half)/1000).toFixed(2),X(x),h-3);
  c.textAlign='right';c.fillText(`${(half/500).toFixed(2)} km`,w-10,h-3);
  const gradient=c.createLinearGradient(0,6,0,h-20);gradient.addColorStop(0,'#58a9928a');gradient.addColorStop(1,'#58a99212');
  c.fillStyle=gradient; c.lineWidth=1.8;c.strokeStyle='#187561';
  let start=null,last;
  for(const p of [...data,null]){
    if(p){
      if(!start){start=p;c.beginPath();c.moveTo(X(p.x),Y(p.z));}
      c.lineTo(X(p.x),Y(p.z));last=p;
    }else if(start){
      c.stroke();c.lineTo(X(last.x),Y(lo));c.lineTo(X(start.x),Y(lo));c.closePath();c.fill();start=null;
    }
  }
  if(windConfig){
    const wind=createWind(grid,windConfig);
    const count=Math.max(2,Math.floor((w-66)/52*Math.sqrt(density)));
    const step=2*half/count;
    c.save();
    c.beginPath();c.rect(42,5,w-54,h-23);c.clip();
    for(let z=Math.ceil(lo/PROFILE_WIND_ALTITUDE_STEP)*PROFILE_WIND_ALTITUDE_STEP;z<=hi;z+=PROFILE_WIND_ALTITUDE_STEP){
      c.strokeStyle=c.fillStyle=windColor;
      c.lineWidth=1.15;
      for(let i=0;i<=count;i++){
        const x=-half+i*step;
        const g=surface(grid,x,point.y);
        if(!g||z<g.z+5)continue;
        const q=wind.sample({x,y:point.y,z},time);
        const px=X(x),py=Y(z),planar=Math.hypot(q.x,q.z);
        if(planar<.03*Math.abs(q.y)){
          if(Math.abs(q.y)<.001)continue;
          c.beginPath();c.arc(px,py,3.1,0,Math.PI*2);c.stroke();
          c.fillRect(px-.7,py-.7,1.4,1.4);
          if(q.y>0){
            c.beginPath();c.moveTo(px-1.4,py-1.4);c.lineTo(px+1.4,py+1.4);
            c.moveTo(px-1.4,py+1.4);c.lineTo(px+1.4,py-1.4);c.stroke();
          }
          continue;
        }
        if(planar<.001)continue;
        const angle=Math.atan2(-q.z,q.x);
        const span=Math.min(24,7+planar*2.1);
        const dx=Math.cos(angle)*span*.5,dy=Math.sin(angle)*span*.5;
        const tx=px+dx,ty=py+dy;
        c.beginPath();c.moveTo(px-dx,py-dy);c.lineTo(tx,ty);c.stroke();
        c.beginPath();c.moveTo(tx,ty);
        c.lineTo(tx-4.7*Math.cos(angle-.50),ty-4.7*Math.sin(angle-.50));
        c.lineTo(tx-4.7*Math.cos(angle+.50),ty-4.7*Math.sin(angle+.50));
        c.closePath();c.fill();
      }
    }
    c.restore();
  }
  c.beginPath();c.strokeStyle='#d78231';c.lineWidth=1.3;c.moveTo(X(point.x),Y(hi));c.lineTo(X(point.x),Y(lo));c.stroke();
  c.beginPath();c.arc(X(point.x),Y(point.z),4.5,0,Math.PI*2);c.fillStyle='#ee9140';c.fill();c.strokeStyle='white';c.stroke();
}
function paint(fast=false){
  if(mission.locked){mission.draw();return;}
  if(!grid)return;
  camera=render(map,grid,view,fast);
  if(!camera)return;
  placeMarker();
  mission.draw();
  $('north').lastElementChild.style.transform=`rotate(${Math.atan2(Math.sin(view.yaw),Math.cos(view.yaw)*Math.sin(view.pitch))}rad)`;
  const meters=[2000,1000,500,200,100,50,20,10,5,2,1,.5].find(n=>n*camera.scale<=115)||.2;
  $('scale').style.width=`${meters*camera.scale}px`;
  $('scale').firstElementChild.textContent=meters>=1000?`${meters/1000} km`:`${meters} m`;
  const top=view.pitch===Math.PI/2;
  $('top').classList.toggle('active',top);$('orbit').classList.toggle('active',!top);
}
let raf=0,timer;
function move(){
  if(!raf)raf=requestAnimationFrame(()=>{raf=0;paint(true);});
  clearTimeout(timer);timer=setTimeout(()=>paint(),140);
}
function reset(){
  view=initial();$('factor').textContent='1.0×';$('exag').value='1';paint();
}
function activate(result,original=result){
  ++activeLoad;base=original;grid=result;mission.newGrid();
  const {code,halfX,halfY,stepX,stepY}=grid;
  updateAtlas(grid);
  $('notice').hidden=true;
  $('synthetic').value=grid.center_check?'':code;
  $('location').textContent=names[code]||`祁连山 · ${terrainName(code)}`;
  $('dataset').textContent=grid.center_check?`${code==='custom'?'自定义':code}　/　WGS 84　/　SRTM DEM`:'合成地形　/　局部米制坐标';
  $('extent').textContent=`${+(halfX/500).toFixed(2)} × ${+(halfY/500).toFixed(2)} km`;
  $('spacing').textContent=stepX===stepY?`${+stepX.toFixed(2)} m`:`${stepX.toFixed(1)} × ${stepY.toFixed(1)} m`;
  $('min').textContent=`${Math.round(grid.min)} m`;$('max').textContent=`${Math.round(grid.max)} m`;
  $('range').textContent=`${grid.min.toFixed(1)} – ${grid.max.toFixed(1)} m`;
  $('relief').textContent=`${grid.range.toFixed(1)} m`;
  $('interval').textContent=`${grid.interval} m`;
  $('legend').hidden=!grid.range;
  $('status').textContent=grid.center_check?(grid.valid_count===grid.nx*grid.ny?'本地 DEM 已加载':'已加载 · 含无效区域'):'使用合成测试面';$('status').className='ok';
  point=null;reset();sample(0,0);
}
async function select(code){
  clearTimeout(noticeTimer);
  if(mission.locked)return false;
  const id=++activeLoad;
  $('status').textContent='正在读取地形';$('status').className='';$('notice').hidden=true;
  try{
    const result=await loadGrid(code);
    if(id===activeLoad&&!mission.locked){activate(result);return true;}
  }catch(e){
    if(id!==activeLoad)return;
    $('notice').hidden=false;$('notice').textContent=e.message;
    $('status').textContent='加载失败';
    $('synthetic').value=grid&&!grid.center_check?grid.code:'';
  }
}
const updateAtlas=createAtlas({get,loadGrid,activate,select});
$('synthetic').onchange=e=>select(e.target.value);
$('exag').oninput=e=>{view.exag=Number(e.target.value);$('factor').textContent=view.exag.toFixed(1)+'×';move();};
$('contours').onchange=e=>{view.contours=e.target.checked;paint();};
$('showProfile').onchange=e=>{$('dock').classList.toggle('compact',!e.target.checked);drawProfile();};
$('reset').onclick=()=>{mission.freeCamera();reset();};
$('north').onclick=()=>{view.yaw=0;paint();};
$('top').onclick=()=>{view.pitch=Math.PI/2;view.yaw=0;paint();};
$('orbit').onclick=()=>{view.pitch=.63;view.yaw=-.35;paint();};
const zoom=f=>{
  if(view.metersPerPixel)view.metersPerPixel=Math.min(15,Math.max(.012,view.metersPerPixel/f));
  else view.zoom=Math.max(.45,Math.min(120,view.zoom*f));
  move();
};
$('plus').onclick=()=>zoom(1.25);$('minus').onclick=()=>zoom(.8);
$('center').onclick=()=>{
  if(point && $('marker').hidden){
    delete view.focus;delete view.metersPerPixel;
    Object.assign(view,{pitch:Math.PI/2,yaw:0,zoom:1,panX:0,panY:0});paint();
  }else sample(0,0);
};
chart.onclick=e=>{if(point)sample(Math.max(-1,Math.min(1,2*(e.offsetX-42)/(chart.clientWidth-54)-1))*grid.halfX,point.y);};
map.onwheel=e=>{e.preventDefault();zoom(Math.exp(-e.deltaY*.001));};
map.oncontextmenu=e=>e.preventDefault();
let drag;
map.onpointerdown=e=>{map.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,pan:e.button===2||e.shiftKey,view:{...view}};};
map.onpointermove=e=>{
  if(!drag)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(Math.hypot(dx,dy)<3&&!drag.moved)return;
  drag.moved=true;
  if(drag.pan){mission.freeCamera();view.panX=drag.view.panX+dx;view.panY=drag.view.panY+dy;}
  else{view.yaw=drag.view.yaw+dx*.007;view.pitch=Math.max(.12,Math.min(Math.PI/2,drag.view.pitch+dy*.006));}
  move();
};
map.onpointerup=e=>{
  if(!mission.locked&&drag&&!drag.moved&&!drag.pan){const pt=camera?.pick(e.offsetX,e.offsetY);if(pt)sample(...pt);else sample(NaN,NaN);}
  drag=null;
};
map.onpointercancel=map.onlostpointercapture=()=>{drag=null;};
map.onkeydown=e=>{
  if(mission.locked||!e.key.startsWith('Arrow'))return;
  e.preventDefault();view.yaw+=({ArrowLeft:-.12,ArrowRight:.12}[e.key]||0);
  view.pitch=Math.min(Math.PI/2,Math.max(.12,view.pitch+({ArrowUp:.08,ArrowDown:-.08}[e.key]||0)));move();
};
new ResizeObserver(()=>paint()).observe($('stage'));
function modal(title,html){mission.pause();$('title').textContent=title;$('contents').innerHTML=html;$('dialog').showModal();$('dialog').scrollTop=0;}
$('close').onclick=()=>$('dialog').close();
$('source').onclick=()=>{
  const c=grid?.center_check;
  modal('数据与坐标说明',`<p>每个窗口使用以中心为原点的等距方位投影。X 向东，Y 向北，Z 向上；坐标和高程均以米计。</p>
  ${grid?`<dl><dt>有效格点</dt><dd>${grid.valid_count} / ${grid.nx*grid.ny}</dd>${c?`<dt>经度范围 °E</dt><dd>${grid.bounds.west.toFixed(9)} – ${grid.bounds.east.toFixed(9)}</dd><dt>纬度范围 °N</dt><dd>${grid.bounds.south.toFixed(9)} – ${grid.bounds.north.toFixed(9)}</dd><dt>原图中心像元</dt><dd>行 ${c.source_row}　列 ${c.source_col}</dd><dt>原像元高程</dt><dd>${c.source_height} m</dd><dt>双线性重采样</dt><dd>${c.grid_height.toFixed(3)} m</dd><dt>高程变化</dt><dd>${c.delta_m.toFixed(3)} m</dd>`:'<dt>高程来源</dt><dd>合成测试面</dd>'}</dl>`:''}
  <p>真实地形取自张举涛、张成琦、冯起（2020），祁连山地区 30 m 分辨率数字高程模型，国家冰川冻土沙漠科学数据中心。DOI 10.12072/ncdc.qlsst.db0007.2020。</p><p>三角网插值用于显示、采样和接触检查。30 m 地形无法分辨实际起落场地、树木和导线。合成测试面仅用于数值试验。</p><details><summary>开发诊断</summary><button id="runBench">运行基准验证</button></details>`);
  $('runBench').onclick=()=>{const rows=runBenchmarks(),passed=rows.filter(r=>r.pass).length,m=grid?.center_check&&point?checkMass(point.z):null;modal('基准验证',`<h3>独立物理算例　${passed} / ${rows.length} 通过</h3>${rows.map(r=>`<details><summary>${r.title}<span class="${r.pass?'':'error'}">${r.value} ${r.unit}　${r.pass?'通过':'复查'}</span></summary><p>${r.detail} 对照值为 ${r.expected} ${r.unit}。</p></details>`).join('')}<p>定长索重张紧按冲量计算。步内平均力依赖时间步长，不能用于判定瞬时峰值。</p><h3>原始坡面基准</h3>${siteReport()}${m?`<h3>FC100 双电吊运 · 质量核算示例</h3><p>94 kg 基准质量，加货物 20 kg、假设吊绳 0.6 kg 和吊钩 1.5 kg，合计 ${m.total.toFixed(1)} kg。${m.limit===null?'超出海拔范围。':`该高程下${m.interpolated?'线性插值估算':'手册'}的总重上限为 ${m.limit.toFixed(1)} kg。`}</p>`:''}`);};
};
const mission=mountMission({
  get grid(){return grid;},get base(){return base;},get point(){return point;},
  get view(){return view;},get camera(){return camera;},
  replace(next){grid=next;if(point)sample(point.x,point.y);paint();},
  restoreGrid(saved){const original={...saved,pads:[],patches:new Map()};activate(saved,original);},
  paint,reset,select,sample,modal,drawProfile,
});
if(new URLSearchParams(location.search).get('demo')==='S2')$('training').click();
else select('V1');
