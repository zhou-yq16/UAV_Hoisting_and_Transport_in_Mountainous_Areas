import {aircraftProfiles,aircraftProfile} from './core/aircraft.mjs';
import {bindLayers} from './layers.mjs';
import {buildTerrain} from './core/pads.mjs';
import {createCoupledFlight} from './core/coupled.mjs';
import {autoMission} from './core/auto-mission.mjs';
import {DEFAULT_CRUISE_RISE} from './core/route-plan.mjs';
import {createScene} from './scene.mjs';
import {createControls} from './controls.mjs';
import {installHistory} from './history.mjs';
import {installReference} from './reference.mjs';
import {makeRecord} from './core/record.mjs';
import {drawVehicles} from './vehicles.mjs';
import {checkMass} from './core/terrain.mjs';
import {drawSeriesChart} from './series-chart.mjs';

const $=id=>document.getElementById(id);
const fmt=(n,d=1)=>Number.isFinite(n)?(Math.abs(n)<0.5*10**-d?0:n).toFixed(d):'—';
const windFields=['wind','windTo','gust','seed','shear','terrainWind','temperatureC','seaLevelPressurePa','forestSeed','forestDensity','forestCollision'];
const fields=[...windFields,'aircraft','mass','length','segments','EA','damping','offset','loadOffset',
  'bridle','swivel','twistK','twistDamping','breakForce','branchBreakForce','breakDelay'];
function contactText(s){return [s?.ground&&'触地',s?.cargo&&'载荷',s?.self&&'自接触',s?.branch&&'吊带'].filter(Boolean).join('、');}
const instructions=`<h3>操控</h3><p>美国手：W/S 升降，↑/↓ 前后；日本手：W/S 前后，↑/↓ 升降。A/D 转向，←/→ 平移。按 1 选择 GPS 定位，按 2 选择 ATTI 姿态模式；空格暂停，G 脱钩，V 切换视角，C 俯视。</p><h3>吊运</h3><p>设置 A、B 场地和工况后开始。手动任务由飞手操控；自动任务按安全约束规划路线。紫线为计划路线，蓝线为实飞轨迹。完成后可保存记录，在历史中回放或载入同一工况重新飞行。</p>`;
const deg=180/Math.PI;
const put=(id,value)=>{const el=$(id);if(el.textContent!==value)el.textContent=value;};

export function mountMission(host){
  let kind='box',record=null,frame=null,config=null,sessionGrid=null,suspended=null;
  let running=false,replay=false,playing=false,cursor=0,lastTime=0,animation=0,watchdog=0;
  let release=false,warning='',warningUntil=0,eventCount=0,loading=false,mode='gps';
  let scene, lastPanel=0,lastChart=0, planner=null, automation=null,reference=null;
  const isAuto=()=>record?.scenario.route!=null;
  $('cruiseRise').value=DEFAULT_CRUISE_RISE;
  const pilot=createControls({pause,action});
  const pads=()=> (sessionGrid||host.grid)?.pads||[];
  const pad=id=>pads().find(p=>p.id===id);
  const focus=()=>$('scene').focus({preventScroll:true});
  for(const a of aircraftProfiles)$('aircraft').add(new Option(a.label,a.id));
  const layers=bindLayers(host,draw,focus);
  function note(text,issue=false){put('taskNote',text);$('taskNote').classList.toggle('issue',issue);}
  function panel(on){
    if(record&&!on)return;
    $('envPanel').hidden=on;$('missionPanel').hidden=!on;
    $('environment').setAttribute('aria-pressed',String(!on));$('mission').setAttribute('aria-pressed',String(on));
    document.querySelector('aside').scrollTop=0;
    refresh();
  }
  function settings(preview=false){
    const c={forestVersion:1};
    if(!preview){
      const climb=$('climbSpeed'),descent=$('descentSpeed');
      for(const [input,label] of [[climb,'最大上升速度'],[descent,'最大下降速度']])
        if(!input.checkValidity())throw RangeError(label+'须为 0.2–10 m/s');
      const aircraft=aircraftProfile($('aircraft').value);
      aircraft.control.climbSpeed=climb.valueAsNumber;aircraft.control.descentSpeed=descent.valueAsNumber;
      Object.assign(c,{kind,mode,layout:pilot.layout,groundStart:true,aircraft});
    }
    for(const id of preview?windFields:fields){
      const el=$(id);
      if(id==='branchBreakForce'&&(kind!=='beam'||!$('bridle').checked))continue;
      if(['twistK','twistDamping'].includes(id)&&$('swivel').checked)continue;
      if(el.type==='checkbox'){c[id]=el.checked;continue;}
      if(el.type!=='number'||(id==='temperatureC'&&!el.value&&!el.validity.badInput))continue;
      if(!el.value||!el.validity.valid||!Number.isFinite(el.valueAsNumber)){
        if(!preview)el.closest('details')?.setAttribute('open','');
        const where=!preview&&id.startsWith('forest')?'请回到环境建模，':'';
        throw RangeError(`${where}请检查${el.parentElement.firstChild.textContent}的数值范围`);
      }
      c[id]=el.valueAsNumber;
    }
    const dir=$('windTo').value, d=c.wind/(dir.length===2?Math.SQRT2:1);
    c.windX=dir.includes('E')?d:dir.includes('W')?-d:0;
    c.windY=dir.includes('N')?d:dir.includes('S')?-d:0;
    return c;
  }
  function refresh(){
    const a=pad('A'),b=pad('B'),both=a&&b, busy=loading||!!planner;
    $('taskType').disabled=!!record||busy;
    $('cruiseRise').disabled=!!record||busy;
    for(const id of ['climbSpeed','descentSpeed'])$(id).disabled=!!record||busy;
    $('cruiseRiseRow').hidden=(record?!isAuto():$('taskType').value!=='auto');
    for(const id of ['A','B']){
      const p=pad(id),button=$('go'+id);
      button.lastElementChild.textContent=p?`X ${fmt(p.x)}　Y ${fmt(p.y)}\n标高 ${fmt(p.z,2)} m`:`未设${id==='A'?'起点':'终点'}`;
      button.disabled=!p;$('remove'+id).disabled=!p||!!record||busy;
    }
    $('padInfo').textContent=both?`模拟整平 30 × 30 m　间距 ${fmt(Math.hypot(b.x-a.x,b.y-a.y))} m`:'单击地形采样后设为起点和终点，或载入 S2 练习场。';
    $('routeView').hidden=!both;
    $('clearPads').disabled=!pads().length||busy;$('restart').disabled=!record;
    $('environment').disabled=!!record;
    for(const key of [...fields,'box','beam','training'])$(key).disabled=!!record||busy;
    for(const key of ['box','beam'])$(key).setAttribute('aria-pressed',String(kind===key));
    for(const key of ['setA','setB'])$(key).disabled=!host.point||busy||!!record;
    const aircraft=aircraftProfile($('aircraft').value);
    put('aircraftNote',`${aircraft.mass} kg 基准 · ${aircraft.footprint.join(' × ')} m 外廓 · 飞控未标定`);
    $('aircraftNote').title=aircraft.source;
    $('bridleRow').hidden=kind!=='beam';
    $('branchBreakRow').hidden=kind!=='beam'||!$('bridle').checked;
    $('torsion').hidden=$('swivel').checked;
    put('obstacleNote',$('forestCollision').checked?'植被碰撞已启用，隐藏植被仍会检测。':'');
    const m=$('mass').valueAsNumber;
    $('weight').textContent='';$('weight').classList.remove('issue');
    if(m>0&&Number.isFinite(m)){
      const weight=checkMass(a?.z??0,{aircraft,cargo:m,rope:Math.max(0,$('length').valueAsNumber||0)*0.05});
      $('weight').textContent=`模型总质量 ${fmt(weight.total)} kg`+(a&&host.grid?.center_check?(weight.limit==null?' · 起点海拔超限':` · 起点上限 ${fmt(weight.limit)} kg`):'');
      $('weight').classList.toggle('issue',!!(a&&host.grid?.center_check&&!weight.allowed));
    }
    if(!record){
      const automatic=$('taskType').value==='auto';
      $('fly').disabled=!both||loading||!!planner;
      put('fly',planner?'规划航线中…':automatic?'开始自动吊运':'开始仿真');$('release').disabled=true;
      note(planner?'正在检查直达净空与可用绕行走廊。':both?'主索预挂，机头朝北。空格暂停。':'请先设置 A、B 两处场地。');
    }
  }
  function apply(sites){
    if(record||planner||!host.base)return false;
    try{
      const next=buildTerrain(host.base,sites);
      host.replace(next);refresh();return true;
    }catch(e){note(e.message,true);return false;}
  }
  function centerOn(p,mpp,pitch){
    const view=host.view;
    Object.assign(view,{focus:p,metersPerPixel:mpp,panX:0,panY:0});
    if(pitch!=null)Object.assign(view,{yaw:0,pitch,exag:1});
    $('exag').value=view.exag;$('factor').textContent=view.exag.toFixed(1)+'×';
  }
  function freeCamera(){$('routeView').classList.remove('active');}
  function route(){
    const a=pad('A'),b=pad('B');if(!a||!b)return;
    freeCamera();$('routeView').classList.add('active');
    const width=$('map').clientWidth,height=$('map').clientHeight;
    const scale=Math.max((Math.abs(a.x-b.x)+60)/(.8*width),(Math.abs(a.y-b.y)+Math.abs(a.z-b.z)+65)/(.78*height));
    centerOn({x:(a.x+b.x)/2,y:(a.y+b.y)/2,z:(a.z+b.z)/2+3},scale,1.03);host.paint();
  }
  function local(id){
    const p=pad(id);if(!p)return;
    freeCamera();centerOn(p,65/Math.min($('map').clientHeight,$('map').clientWidth),1.06);
    if(!record)host.sample(p.x,p.y);host.paint();
  }
  for(const id of ['A','B']){
    $('set'+id).onclick=()=>{
      if(!host.point||loading)return;
      const {x,y}=host.point;
      panel(true);
      if(apply([...pads().filter(p=>p.id!==id),{id,x,y}])){
        if(pads().length===2)route();else note(`${id} 场地已整平。请选择另一点，点击场地名称可放大。`);
      }
    };
    $('remove'+id).onclick=()=>{if(apply(pads().filter(p=>p.id!==id))){freeCamera();host.reset();}};
    $('go'+id).onclick=()=>local(id);
  }
  $('mission').onclick=()=>panel(true);$('environment').onclick=()=>panel(false);
  $('help').onclick=()=>host.modal('吊运仿真操作说明',instructions);
  for(const key of ['box','beam'])$(key).onclick=()=>{kind=key;refresh();};
  for(const key of fields)$(key).oninput=()=>{
    refresh();if(windFields.includes(key)){layers.sync();draw();}
  };
  $('routeView').onclick=route;
  $('training').onclick=async()=>{
    if(record||loading||planner)return;
    loading=true;refresh();
    try{
      if(!await host.select('S2')){panel(false);return;}
      kind='box';setMode('gps');
      for(const id of fields){
        const el=$(id);
        if(el.type==='checkbox')el.checked=el.defaultChecked;
        else if(el.type==='number')el.value=el.defaultValue;
        else el.selectedIndex=0;
      }
      layers.sync();panel(true);
      if(apply([{id:'A',x:0,y:0},{id:'B',x:80,y:0}]))route();
    }finally{loading=false;refresh();}
  };
  function draw(){
    if(!frame){layers.preview(()=>settings(true));host.drawProfile();drawVehicles($('vehicles'),host.camera,host.grid,host.view,null,null,[]);return;}
    scene??=createScene($('scene'),draw);
    const opts=layers.options();
    scene.draw(sessionGrid,frame,config,opts.trail?record.trail(frame):[],{...opts,plan:record.scenario.route?.waypoints,reference:!isAuto()&&!record.readOnly?reference?.path:[]});
    put('obstacleStatus',config.forestCollision?(opts.trees?'植被碰撞已启用':'植被已隐藏，碰撞仍有效'):'');
  }
  function camera(name){
    if(!record)return;
    const el=$('camera');
    if(name)el.value=name;else el.selectedIndex=(el.selectedIndex+1)%el.options.length;
    draw();focus();
  }
  $('camera').onchange=e=>camera(e.target.value);
  $('cycle').onclick=()=>camera();
  $('homeView').onclick=()=>{scene?.reset();focus();};
  function showMode(value){
    for(const id of ['gps','atti']){
      const button=$(id), pressed=String(id===value);
      if(button.getAttribute('aria-pressed')!==pressed)button.setAttribute('aria-pressed',pressed);
      button.disabled=replay||isAuto()||!!(frame?.done||frame?.error);
    }
  }
  function setMode(value){
    if(replay||isAuto()||frame?.done||frame?.error)return;
    mode=value;showMode(mode);if(record)focus();
  }
  for(const id of ['gps','atti'])$(id).onclick=()=>setMode(id);
  function telemetry(){
    const wind=frame.wind, q=frame.droneQ, c=frame.cargoQ;
    put('heading',Number.isFinite(frame.yaw)?fmt(Math.round((frame.yaw*deg%360+360)*10)%3600/10)+'°':'—');
    if(q){
      const [x,y,z,w]=q;
      const roll=Math.atan2(2*(y*w-x*z),1-2*(x*x+y*y)),pitch=Math.asin(Math.max(-1,Math.min(1,2*(x*w+y*z))));
      put('tilt',`${fmt(roll*deg)}° / ${fmt(pitch*deg)}°`);
    }else put('tilt','—');
    put('inclination',c?fmt(Math.acos(Math.max(-1,Math.min(1,1-2*(c[0]**2+c[1]**2))))*deg)+'°':'—');
    put('localWind',wind?`${fmt(Math.hypot(wind.x,wind.y,wind.z))} m/s`:'—');
    const azimuth=wind&&Math.hypot(wind.x,wind.y)>.01?`${Math.round(Math.atan2(wind.x,wind.y)*deg+360)%360}°`:'—';
    put('windDirection',wind?`${azimuth} / ${fmt(wind.z,2)} m/s`:'—');
    put('density',wind?`${fmt(wind.rho,3)} kg/m³`:'—');
    put('piloting',frame.mode==='atti'?'姿态 ATTI':frame.mode==='gps'?'定位 GPS':'—');
    put('contacts',contactText(frame.contactState)||(frame.contactState?'无':'—'));
    put('twist',Number.isFinite(frame.twist)?`${fmt(frame.twist*deg)}° / ${fmt(frame.torque,2)} N·m`:'—');
    put('branchLoads',frame.branches?.map(b=>b.broken?'已断':fmt(b.tension)).join(' / ')||'—');
    showMode(replay?frame.mode:mode);
    for(const [key,field,unit] of [['agl','agl','m'],['clearance','clearance','m'],['speed','speed','m/s'],
      ['tension','tension','N'],['bottomForce','bottomTension','N'],['swing','swing','°'],['swingRate','swingRate','°/s'],['thrust','thrust','N']]){
      put(key,key==='agl'&&frame.droneGrounded?'接地':Number.isFinite(frame[field])?`${fmt(frame[field],key==='clearance'?2:1)}${unit==='°'?'':' '}${unit}`:'—');
    }
  }
  function renderFrame(force=false){
    if(!frame)return;
    draw();
    pilot.show(frame.sticks?.layout?frame:{...frame,sticks:{...frame.sticks,layout:config.layout}},running);
    const now=performance.now();
    if(!force&&now-lastPanel<50)return;
    lastPanel=now;
    if($('analysisDialog').open&&(force||now-lastChart>=100)){drawSeriesChart($('seriesChart'),record,frame.time);lastChart=now;}
    telemetry();
    const target=pad('B'),dx=target.x-frame.cargo.x,dy=target.y-frame.cargo.y;
    $('nose').setAttribute('transform',`rotate(${(frame.yaw||0)*deg} 26 26)`);
    const bearing=Math.atan2(dx,dy);
    $('targetBearing').setAttribute('transform',`translate(${17*Math.sin(bearing)} ${17*(1-Math.cos(bearing))})`);
    $('targetBearing').style.visibility=Math.hypot(dx,dy)<.1?'hidden':'visible';
    put('lineState',frame.rupture?(frame.rupture.kind==='branch'&&frame.breakIndex<0?'吊带断裂':'主索断裂'):frame.attached?(frame.taut?'主索受拉':frame.slack<.005?'主索松弛':`松绳 ${fmt(frame.slack,2)} m`):'已脱钩');
    put('phase',(replay?'回放 · ':!running&&!frame.done&&!frame.error?'暂停 · ':'')+frame.phase);
    put('elapsed',fmt(frame.time,2)+' s');
    const a=frame.yaw||0,f=dx*Math.sin(a)+dy*Math.cos(a),r=dx*Math.cos(a)-dy*Math.sin(a);
    put('guidance',frame.inB?'货物位于 B 区':`至 B　${f>=0?'前':'后'} ${fmt(Math.abs(f))}　${r>=0?'右':'左'} ${fmt(Math.abs(r))} m`);
    put('distance',fmt(Math.hypot(dx,dy))+' m');
    put('position',`机体 X ${fmt(frame.drone.x)}　Y ${fmt(frame.drone.y)}　Z ${fmt(frame.drone.z)} m`);
    put('duration',`${fmt(frame.time,3)} / ${fmt(record.latest.time,3)} s`);
    $('seek').max=record.latest.time;$('seek').value=frame.time;
    for(const [id,key,label,unit] of [['maxForce','tension','上端',' N'],['maxBottom','bottomTension','下端',' N'],['maxSwing','swing','摆角','°']]){
      const value=record.peaks[key]?.[key];$(id).disabled=!Number.isFinite(value);
      put(id,label+' '+(Number.isFinite(value)?fmt(value)+unit:'—'));
    }
    while(eventCount<record.events.length){
      const e=record.events[eventCount],prev=record.events[eventCount-1];
      const contact=contactText(e.contactState),changed=prev&&contact!==contactText(prev.contactState);
      const action=e.error||(e.sticks?.release&&e.notice?'脱钩未完成':e.phase);
      const waypoint=isAuto()&&e.auto?.stage==='cruise'
        ?` · 航点 ${e.auto.waypoint}/${record.scenario.route.waypoints.length-1}`:'';
      $('events').add(new Option(`${fmt(e.time,3)} s　${action} ${changed?'· '+(contact||'索离开接触')+' ':''}${e.mode?.toUpperCase()||''}${waypoint}`,String(eventCount++)));
    }
    const us=pilot.layout==='mode2';
    if(frame.impact)note(`断裂后载荷撞地，接触前载荷速度 ${fmt(frame.impact.speed,2)} m/s。`,true);
    else if(frame.error)note(frame.error,true);
    else if(frame.auto?.dangerous)note('危险工况：摆角峰值 '+fmt(frame.auto.peakSwing,1)+'°，已超过 15°阈值；自动吊运继续执行。',true);
    else if(replay&&frame.notice)note(frame.notice,true);
    else if(record.readOnly)note('历史记录只读。退出后返回原现场。');
    else if(replay)note('回放中。返回现场可查看最新状态。');
    else if(frame.done)note('已在 B 区落货并脱钩，可保存或回放。');
    else if(frame.rupture)note(frame.attached?'单侧吊带断裂，另一支仍在受力。': '吊索断裂，载荷下落中。',true);
    else if(frame.cargoDamage&&!frame.done&&frame.time-frame.cargoDamage.time<4)note(`起降整平区接地冲击：峰值 ${fmt(frame.cargoDamage.speed,2)} m/s，最大地形侵入 ${fmt(frame.cargoDamage.penetration,3)} m；已校正接触并继续仿真。`,true);
    else if(now<warningUntil)note(warning,true);
    else if(!running)note('仿真暂停，确认松杆后按空格继续。');
    else if(isAuto())note(frame.notice||`${frame.phase}。空格暂停。`);
    else if(frame.droneGrounded)note(`按 ${us?'W':'↑'} 从地面起飞；松索收紧和起吊节奏由飞手控制。`);
    else if(frame.grounded)note(frame.inB?'松杆停稳后按 G 脱钩。':`按 ${us?'W':'↑'} 提升货物，离地后再水平移动。`);
    else note(frame.inB?`待摆动减小后按 ${us?'S':'↓'} 下降。`:mode==='gps'?'按机头方向操控，松杆刹停。':'姿态模式松杆回平，注意水平漂移。');
  }
  function input(){
    if(automation)return running?automation.command():null;
    const axes=pilot.read(1/120);
    if(!running)return null; // Polling a lost controller can pause synchronously.
    const command={...axes,mode,release};release=false;return command;
  }
  function displayMode(){
    const active=!!record,archive=!!record?.readOnly;
    layers.mode(active);document.body.classList.toggle('flying',active);$('dock').hidden=active;
    for(const id of ['flightBadge','recorder','scene','sceneTools','telemetry'])$(id).hidden=!active;
    $('saveFlight').hidden=!active||archive;
    $('restart').hidden=!active||archive;
    put('operation',active?'V 切换视角　C 俯视　1 / 2 飞行模式　空格暂停':'拖动旋转　右键平移　滚轮缩放　单击采样');
    refresh();showMode(mode);
    if(!active){pilot.show(null,false);return;}
    put('sceneName',archive?'历史回放':replay?'轨迹回放':isAuto()?'自动吊运':'手动吊运');
    const routeLabel=record.scenario.route?.kind==='direct'?' · 直达':record.scenario.route?.kind==='detour'?' · 绕行':record.scenario.route?.kind==='none'?' · 无解':'';
    put('sceneDetail',`${config.kind==='box'?'箱型':'长条型'} · ${config.mass} kg${routeLabel}${frame.done?' · 已完成':''}${frame.auto?.dangerous?' · 危险工况':''}`);
    put('xy',`${config.aircraft?.label||'历史机型'}　参考风 ${fmt(Math.hypot(config.windX,config.windY))} m/s　${config.segments??'—'} 段索`);
    $('fly').disabled=false;
    put('fly',archive?'退出历史':running?'暂停仿真':replay?'返回现场':frame.error||frame.done?'重新练习':'继续仿真');
    put('playback',playing?'暂停回放':'回放');$('live').disabled=!replay;put('live',archive?'退出历史':'返回现场');
    $('release').disabled=!running||isAuto()||!!frame.rupture;
  }
  function cancelTick(){
    cancelAnimationFrame(animation);clearTimeout(watchdog);
  }
  function schedule(){
    if(!running&&!playing)return;
    // The browser can withhold animation callbacks while the canvas is first
    // composited. Keep sampling controls in the foreground on the same clock.
    animation=requestAnimationFrame(tick);
    watchdog=setTimeout(tick,25);
  }
  function stop(){
    cancelTick();running=playing=release=false;pilot.reset();
  }
  function pause(){
    if(!running&&!playing)return;
    stop();displayMode();renderFrame(true);
  }
  function tick(){
    cancelTick();
    if(document.hidden){pause();return;}
    const now=performance.now(),delta=(now-lastTime)/1000;lastTime=now;
    if(delta>1){pause();note('窗口响应中断，已暂停。',true);return;}
    if(running){
      const before=record.events.length;
      try{frame=record.advance(delta,input);}catch(e){pause();note(`求解中断：${e.message}`,true);return;}
      // An input can fall between two displayed frames. Preserve its response even on a slow frame.
      for(let i=before;i<record.events.length;i++){
        const event=record.events[i];
        if(event.notice&&event.sticks?.release){warning=event.notice;warningUntil=performance.now()+2400;}
      }
      if(frame.done||frame.error){pause();return;}
    }else if(playing){
      cursor+=delta*Number($('rate').value);frame=record.at(cursor);
      if(cursor>=record.latest.time){pause();return;}
    }else return;
    renderFrame();schedule();
  }
  function run(){
    displayMode();focus();renderFrame(true);lastTime=performance.now();
    schedule();
  }
  function initView(){
    eventCount=0;$('events').length=1;warningUntil=0;
    $('camera').value='chase';scene?.reset();document.querySelector('aside').scrollTop=0;
  }
  function cancelPlanning(){
    planner?.terminate();planner=null;
  }
  function begin(session,grid,nextConfig,planned){
    automation=planned?autoMission(session,planned,nextConfig):null;
    record=makeRecord(automation??session,{modelVersion:planned?'auto':'manual',
      config:nextConfig,pads:grid.pads,terrain:grid.query,...(planned&&{route:planned})});
    sessionGrid=grid;config=nextConfig;mode=config.mode;frame=record.latest;initView();
    if(planned)$('camera').value='route';
    reference?.setVisible(!planned&&!record.readOnly);
    if(!planned)reference?.refresh();
    running=!frame.error&&!document.hidden&&!document.querySelector('dialog[open]');run();
  }
  function start(){
    if(loading||record||planner)return;
    try{
      const nextConfig=settings(), grid=host.grid;
      const automatic=$('taskType').value==='auto';
      if(automatic){
        const rise=$('cruiseRise');
        if(!rise.checkValidity())throw RangeError('偏好离地高度须为 5–120 m；120 m 是硬 AGL 上限，不是推荐作业高度');
        Object.assign(nextConfig,{mode:'gps',task:'auto',cruiseRise:rise.valueAsNumber});
      }
      const session=createCoupledFlight(grid,nextConfig);
      if(!automatic){begin(session,grid,nextConfig,null);return;}
      const worker=new Worker(new URL('./route-worker.mjs',import.meta.url),{type:'module'});
      planner=worker;refresh();
      function finish(result){
        if(planner!==worker)return;
        cancelPlanning();refresh();
        if(record||grid!==host.grid)return;
        if(result.error){note(result.error,true);return;}
        begin(session,grid,nextConfig,result.route);
      }
      worker.onmessage=e=>finish(e.data);
      worker.onerror=()=>finish({error:'无法运行航线规划，请重新启动仿真'});
      worker.postMessage({grid,config:nextConfig,start:session.snapshot().drone});
    }catch(e){cancelPlanning();refresh();note(e.message,true);}
  }
  function resetSession(){
    cancelPlanning();stop();record=frame=config=sessionGrid=suspended=automation=null;replay=false;warningUntil=0;
    reference?.setVisible($('taskType').value==='manual');if($('taskType').value==='manual')reference?.refresh();
    scene?.destroy();scene=null;freeCamera();displayMode();
  }
  function restart(){
    resetSession();if(pads().length===2)route();else host.reset();
    if(host.point)host.sample(host.point.x,host.point.y);
  }
  function review(snapshot){
    if(!record||!snapshot)return;
    stop();replay=true;frame=snapshot;cursor=snapshot.time;
    displayMode();renderFrame(true);
  }

  function loadHistoricalScenario(data){
    const scenario=data.record?.scenario, c=scenario?.config, g=data.grid;
    if(!c||!g?.pads?.some(p=>p.id==='A')||!g.pads.some(p=>p.id==='B'))throw Error('历史记录缺少完整工况或 A/B 场地');
    resetSession();
    kind=c.kind==='beam'?'beam':'box';
    const set=(id,value)=>{const el=$(id);if(!el||value==null)return;if(el.type==='checkbox')el.checked=!!value;else el.value=String(value);};
    for(const id of fields)set(id,c[id]);
    set('aircraft',c.aircraft?.id??c.aircraft);
    if(Number.isFinite(c.windX)&&Number.isFinite(c.windY)){const w=Math.hypot(c.windX,c.windY);set('wind',w);const dirs=[['E',1,0],['NE',Math.SQRT1_2,Math.SQRT1_2],['N',0,1],['NW',-Math.SQRT1_2,Math.SQRT1_2],['W',-1,0],['SW',-Math.SQRT1_2,-Math.SQRT1_2],['S',0,-1],['SE',Math.SQRT1_2,-Math.SQRT1_2]];const d=dirs.reduce((best,x)=>x[1]*(w?c.windX/w:1)+x[2]*(w?c.windY/w:0)>best.score?{key:x[0],score:x[1]*(w?c.windX/w:1)+x[2]*(w?c.windY/w:0)}:best,{key:'E',score:-Infinity});set('windTo',d.key);}
    set('taskType',scenario.route?.kind==='none'||scenario.route?'auto':'manual');
    set('cruiseRise',c.cruiseRise??DEFAULT_CRUISE_RISE);set('climbSpeed',c.aircraft?.control?.climbSpeed??3);set('descentSpeed',c.aircraft?.control?.descentSpeed??3);
    setMode(c.mode==='atti'?'atti':'gps');
    if(c.layout)pilot.setLayout?.(c.layout);
    host.restoreGrid(g);sessionGrid=null;
    layers.sync();panel(true);refresh();route();note('工况已载入。检查参数后开始仿真。');
  }
  function openArchive(data){
    if(!data.grid?.pads?.some(p=>p.id==='B')||!data.record?.readOnly)throw Error('历史记录缺少有效的场地或回放数据');
    cancelPlanning();pause();
    if(!record?.readOnly)suspended={record,sessionGrid,config,frame,cursor,replay,automation,camera:$('camera').value,env:!$('envPanel').hidden};
    automation=null;sessionGrid=data.grid;record=data.record;config=record.scenario.config;reference?.setVisible(false);
    panel(true);initView();review(record.samples[0]);
  }
  function live(){
    if(!record)return;
    stop();
    if(record.readOnly){
      const saved=suspended;suspended=null;
      ({record,sessionGrid,config,frame,cursor,replay,automation}=saved);
      if(!record){resetSession();panel(!saved.env);host.paint();if(host.point)host.sample(host.point.x,host.point.y);return;}
      initView();$('camera').value=saved.camera;reference?.setVisible(!isAuto());
    }else{replay=false;frame=record.latest;}
    displayMode();renderFrame(true);
  }
  installHistory({pause,open:openArchive,getSession:()=>({record,grid:sessionGrid}),loadScenario:loadHistoricalScenario});
  reference=installReference({getGrid:()=>sessionGrid||host.grid,redraw:draw,message:note});
  reference.setVisible($('taskType').value==='manual');
  $('referenceRefresh').onclick=()=>reference.refresh();
  $('referenceClear').onclick=()=>reference.clear();
  reference.refresh();
  function toggle(){
    if(record?.readOnly)return live();
    if(running||playing)return pause();
    if(!record)return start();
    if(replay)return live();
    if(frame.done||frame.error){restart();start();return;}
    running=true;run();
  }
  function action(name){
    if(!record)return;
    if(name==='pause'){
      if(playing||running)pause();else if(replay)$('playback').click();else if(!frame.done&&!frame.error)toggle();
    }else if(name==='release'&&running&&!isAuto())release=true;
    else if(name==='camera')camera();
    else if(name==='mode')setMode(mode==='gps'?'atti':'gps');
  }
  $('playback').onclick=()=>{
    if(playing)return pause();
    if(!replay||cursor>=record.latest.time)review(record.samples[0]);
    playing=true;run();
  };
  $('prev').onclick=()=>review(record.adjacent(frame,-1));
  $('next').onclick=()=>review(record.adjacent(frame,1));
  $('seek').oninput=e=>review(record.at(e.target.valueAsNumber));
  $('openAnalysis').onclick=()=>{if(!record)return;$('analysisDialog').showModal();drawSeriesChart($('seriesChart'),record,frame?.time??0);};
  $('closeAnalysis').onclick=()=>$('analysisDialog').close();
  $('seriesChart').onclick=e=>{if(!record)return;const r=e.currentTarget.getBoundingClientRect();const duration=record.latest.time;const fraction=Math.max(0,Math.min(1,(e.clientX-r.left-60)/(r.width-74)));review(record.at(fraction*duration));};
  window.addEventListener('resize',()=>{if(record&&frame&&$('analysisDialog').open)drawSeriesChart($('seriesChart'),record,frame.time);});
  $('events').onchange=e=>{if(e.target.selectedIndex)review(record.events[Number(e.target.value)]);e.target.selectedIndex=0;};
  for(const [id,field] of [['maxForce','tension'],['maxBottom','bottomTension'],['maxSwing','swing']])
    $(id).onclick=()=>review(record.peaks[field]);
  $('live').onclick=live;$('fly').onclick=toggle;$('taskType').onchange=()=>{refresh();reference?.setVisible($('taskType').value==='manual'&&!isAuto());if($('taskType').value==='manual')reference?.refresh();};
  $('restart').onclick=restart;
  $('clearPads').onclick=()=>{resetSession();apply([]);host.reset();};
  $('release').onclick=()=>action('release');
  window.addEventListener('keydown',e=>{
    if(!record||e.ctrlKey||e.altKey||e.metaKey||document.querySelector('dialog[open]'))return;
    const key={Space:()=>action('pause'),KeyG:()=>action('release'),KeyV:()=>camera(),KeyC:()=>camera('top'),
      Digit1:()=>setMode('gps'),Digit2:()=>setMode('atti')}[e.code];
    if(key){e.preventDefault();if(!e.repeat)key();}
  });
  return {draw,pause,freeCamera,get locked(){return !!record;},get kind(){return kind;},
    profileWind(){
      const {arrows,levels,time,density}=layers.options();
      if(!arrows)return null;
      try{
        const config=settings(true);
        return config.wind>0?{config,levels,time,density}:null;
      }catch{return null;}
    },
    newGrid(){resetSession();},sampled(){for(const key of ['setA','setB'])$(key).disabled=loading||!!planner||!!record;}};
}
