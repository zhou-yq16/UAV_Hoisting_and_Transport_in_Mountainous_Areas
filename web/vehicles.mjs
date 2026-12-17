import {surface} from './core/terrain.mjs';
// Dynamic scene layer. ENU metres; projection and occlusion share the terrain camera. Brush sizes use CSS pixels.
const TAU = Math.PI * 2;
const ink = '#10212d', snow = '#f4fbff', orange = '#ff7627';
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const mix = (a, b, t) => ({x:a.x+(b.x-a.x)*t, y:a.y+(b.y-a.y)*t, z:a.z+(b.z-a.z)*t});

function stroke(ctx, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function path(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i=1; i<points.length; i++) ctx.lineTo(points[i].x, points[i].y);
}

function fill(ctx, color, edge, width=1) {
  ctx.fillStyle = color;
  ctx.fill();
  if (edge) stroke(ctx, edge, width);
}

function face(ctx, points, color, edge, width) {
  path(ctx, points);
  ctx.closePath();
  fill(ctx, color, edge, width);
}

function disc(ctx, p, r, color, edge, width) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  fill(ctx, color, edge, width);
}

// 先把线段裁到视口，再沿屏幕插值采样地形深度。两端均在屏外也可能穿过视口。
function clip(a,b,w,h) {
  let lo=0, hi=1;
  for (const [start,delta,max] of [[a.x,b.x-a.x,w],[a.y,b.y-a.y,h]]) {
    if (delta===0) {
      if (start<0 || start>=max) return null;
    } else {
      const t0=-start/delta, t1=(max-start)/delta;
      lo=Math.max(lo, Math.min(t0,t1));
      hi=Math.min(hi, Math.max(t0,t1));
      if (lo>hi) return null;
    }
  }
  return [lo,hi];
}

function trace(scene, points, color, width, border) {
  const {ctx, project, w, h} = scene;
  ctx.beginPath();
  let end=project(points[0]), drawing=false;
  for (let i=1; i<points.length; i++) {
    const start=end;
    end=project(points[i]);
    const range=clip(start,end,w,h);
    if (!range) {
      drawing=false;
      continue;
    }
    const [lo,hi]=range;
    const n=Math.max(1,Math.ceil(Math.hypot(end.x-start.x,end.y-start.y)*(hi-lo)/4));
    if (lo>0) drawing=false;
    for (let j=drawing?1:0; j<=n; j++) {
      const t=lo+(hi-lo)*j/n;
      const q=t===0 ? start : t===1 ? end : project(mix(points[i-1],points[i],t));
      if (q.visible) {
        if (drawing) ctx.lineTo(q.x,q.y);
        else ctx.moveTo(q.x,q.y);
      }
      drawing=q.visible;
    }
    if (hi<1) drawing=false;
  }
  stroke(ctx, ink+'c9', width+border);
  stroke(ctx, color, width);
}

// 水平凸截面，逆时针。屏幕 y 向下，利用投影绕序剔除背面。
function solid(ctx, at, outline, bottom, top, lid, sides, detail) {
  const low=outline.map(([x,y])=>at(x,y,bottom));
  const high=outline.map(([x,y])=>at(x,y,top));
  for (let i=0; i<low.length; i++) {
    const j=(i+1)%low.length, a=low[i], b=low[j], c=high[i];
    if ((b.x-a.x)*(c.y-a.y)>=(b.y-a.y)*(c.x-a.x)) continue;
    face(ctx, [a,b,high[j],c], sides[i%sides.length], ink, .85);
    detail?.(i,j);
  }
  face(ctx, high, lid, ink, 1.1);
}

function cargo(scene, center, beam) {
  const {ctx, project, scale:s} = scene;
  const at=(x,y,z)=>project({x:center.x+x,y:center.y+y,z:center.z+z});
  const p=at(0,0,0), a=beam?2:.5, b=beam ? .2 : .5;
  const outline=[[-a,-b],[a,-b],[a,b],[-a,b]];
  if (!p.visible && !outline.some(([x,y])=>at(x,y,b).visible)) return;
  if (s<9) {
    if (beam) {
      path(ctx,[at(-a,0,0),at(a,0,0)]);
      stroke(ctx,ink,6);
      stroke(ctx,'#ffbb4b',3.6);
    } else {
      const vertex=(x,y)=>({x:p.x+x,y:p.y+y});
      face(ctx,[vertex(-5,-3),vertex(0,-6),vertex(5,-3),vertex(5,3),vertex(0,6),vertex(-5,3)],'#ffb946',ink,1.4);
      path(ctx,[vertex(-5,-3),p,vertex(5,-3)]);
      stroke(ctx,ink,1);
    }
    return;
  }
  // 束带沿货物表面闭合，明暗面与顶面分别绘制，近侧带遮住后侧边线。
  const offsets=beam?[-1.2,1.2]:[-.29,.29];
  const band=Math.max(1.2,s*(beam ? .105 : .075));
  solid(ctx,at,outline,-b,b,beam?'#ffdc83':'#ffcf74',
    ['#e2832d','#ad5020','#cf6e26','#f59d3e'],(i,j)=>{
      const [x,y]=outline[i], [u,v]=outline[j];
      path(ctx,[at(x,y,-b*.74),at(u,v,-b*.74)]);
      stroke(ctx,'#793614',Math.max(.8,.032*s));
      for (const k of (x===u ? (beam?[]:[0]) : offsets)) {
        const dx=x===u?x:k, dy=x===u?k:y;
        path(ctx,[at(dx,dy,-b),at(dx,dy,b)]);
        stroke(ctx,'#293743',band);
      }
    });
  for (const x of offsets) {
    path(ctx,[at(x,-b,b),at(x,b,b)]);
    stroke(ctx,'#405260',band);
  }
  if (!beam) {
    path(ctx,[at(-a,0,b),at(a,0,b)]);
    stroke(ctx,'#405260',band);
  }
  for (const x of beam?offsets:[0]) disc(ctx,at(x,0,b),Math.max(1.5,.065*s),snow,ink);
}

function rig(scene, frame, beam) {
  const {ctx, project, scale:s}=scene;
  const {cargo:load, hook, drone, attached}=frame;
  if (load) cargo(scene,load,beam);
  if (!hook || !attached) return;
  if (beam && load) {
    for (const x of [-1.2,1.2]) {
      const eye={x:load.x+x,y:load.y,z:load.z+.2};
      trace(scene,[eye,hook],'#ffc04b',clamp(.032*s,1.3,4),1.7);
    }
  }
  // 求解器只提供两个端点，松绳用小幅侧弯示意，不改变挂接点或回放数据。
  const rope=[hook];
  if (frame.slack>1e-6) {
    const bend=Math.min(.55,Math.sqrt(frame.slack*(drone.z-hook.z)*.375));
    for (let i=1; i<12; i++) {
      const t=i/12, q=mix(hook,drone,t);
      q.x+=4*bend*t*(1-t);
      rope.push(q);
    }
  }
  rope.push(drone);
  trace(scene,rope,snow,clamp(.022*s,1.35,3),1.8);
  const p=project(hook);
  if (!p.visible || s<4) return;
  const r=clamp(.084*s,2,9);
  ctx.beginPath();
  ctx.moveTo(p.x,p.y-2.7*r);
  ctx.lineTo(p.x,p.y-1.7*r);
  ctx.arc(p.x,p.y-.85*r,.85*r,-Math.PI/2,.1,true);
  stroke(ctx,ink,r+1.8);
  stroke(ctx,'#ffd35b',r*.85);
  disc(ctx,{x:p.x,y:p.y-2.65*r},r*.72,orange,ink);
}

function droneIcon(ctx, p, angle) {
  ctx.save();
  ctx.translate(p.x,p.y);
  ctx.rotate(angle);
  for (const sign of [-1,1]) {
    path(ctx,[{x:-6,y:sign*6},{x:6,y:-sign*6}]);
    stroke(ctx,ink,4.5);
    stroke(ctx,snow,2);
    for (const x of [-6,6]) disc(ctx,{x,y:sign*6},3.5,ink,snow,1.3);
  }
  face(ctx,[{x:7,y:0},{x:-4,y:4},{x:-4,y:-4}],orange,ink,1.5);
  ctx.restore();
}

function rotor(ctx, hub, s, pitch, angle, front) {
  const r=.68*s, ry=r*Math.sin(pitch);
  ctx.beginPath();
  ctx.ellipse(hub.x,hub.y,r,ry,0,0,TAU);
  fill(ctx,'#bde9f036',ink+'92',1.6);
  stroke(ctx,'#ffffffae',.7);
  // 桨尖扫掠弧和双叶同相，旋转只依赖仿真时间，暂停/回放时保持一致。
  for (const a of [angle,angle+Math.PI]) {
    ctx.beginPath();
    ctx.ellipse(hub.x,hub.y,r*.96,ry*.96,0,a-.98,a);
    stroke(ctx,'#e3f9ffc9',Math.max(.85,.042*s));
    const blade=(x,y)=>({x:hub.x+r*(x*Math.cos(a)-y*Math.sin(a)),
      y:hub.y+ry*(x*Math.sin(a)+y*Math.cos(a))});
    face(ctx,[hub,blade(.39,-.074),blade(.99,-.1),blade(.96,.032),blade(.33,.09)],'#152633cb');
    path(ctx,[blade(.81,-.04),blade(.96,-.04)]);
    stroke(ctx,front?orange:snow,Math.max(1.1,.057*s));
  }
  disc(ctx,hub,Math.max(1.6,.087*s),'#344957',ink);
  disc(ctx,hub,Math.max(.8,.043*s),snow);
}

function aircraft(scene, frame) {
  const {ctx, project, scale:s, view}=scene;
  const {drone:d, yaw=0, time=0}=frame;
  const c=Math.cos(yaw), sn=Math.sin(yaw), az=yaw-view.yaw;
  // 机体 +X 为机头，+Y 为左侧。主索上端与机腹绞盘同点。
  const at=(x,y,z)=>project({x:d.x+x*c-y*sn,y:d.y+x*sn+y*c,z:d.z+z});
  const p=project(d);
  if (s<10) {
    if (p.visible) droneIcon(ctx,p,Math.atan2(-Math.sin(az)*Math.sin(view.pitch),Math.cos(az)));
    return;
  }
  const tube=(points,width,color)=>{
    path(ctx,points);
    stroke(ctx,ink,width+1.8);
    stroke(ctx,color,width);
  };
  const arms=[];
  for (const x of [-.83,.83]) for (const y of [-.76,.76]) {
    const hub=at(x,y,.49);
    if (hub.visible) arms.push({x,y,hub,near:-x*Math.sin(az)-y*Math.cos(az)});
  }
  arms.sort((a,b)=>a.near-b.near);
  const body=p.visible || at(0,0,.44).visible;
  if (body) {
    for (const y of [-.4,.4]) {
      for (const x of [-.24,.24]) tube([at(x,y*.46,.19),at(x,y,0)],.041*s,'#849da7');
      tube([at(-.45,y,.035),at(-.37,y,0),at(.38,y,0),at(.49,y,.055)],.053*s,'#9db5bf');
    }
    disc(ctx,p,.118*s,'#556f7d',ink);
  }
  function arm({x,y,hub}) {
    if (body) {
      tube([at(.25*x,.25*y,.24),at(x,y,.32)],.093*s,'#526875');
      tube([at(.66*x,.66*y,.284),at(.79*x,.79*y,.298)],.103*s,x>0?orange:snow);
    }
    tube([at(x,y,.29),hub],.19*s,'#314757');
    disc(ctx,at(x,y,.29),Math.max(1.1,.049*s),y>0?'#ff5341':'#4affbe',ink,.65);
  }
  for (const a of arms) if (a.near<=0) arm(a);
  if (body) {
    const shell=[[-.44,-.18],[-.29,-.31],[.3,-.31],[.51,-.16],[.51,.16],[.3,.31],[-.29,.31],[-.44,.18]];
    solid(ctx,at,shell,.077,.35,'#dce9e9',['#485d6a','#263c4c','#375668','#db5816']);
    const cap=[[-.34,-.13],[-.24,-.22],[.23,-.22],[.4,-.12],[.4,.12],[.23,.22],[-.24,.22],[-.34,.13]];
    solid(ctx,at,cap,.35,.45,snow,['#98adb5','#6c828e','#94a6ad','#eb6c1d']);
    face(ctx,[at(.12,-.21,.45),at(.25,-.21,.45),at(.39,0,.45),at(.25,.21,.45),at(.12,.21,.45),at(.24,0,.45)],orange);
    for (const x of [-.23,-.15,-.07]) {
      path(ctx,[at(x,-.112,.45),at(x,.112,.45)]);
      stroke(ctx,'#2a404c',Math.max(.7,s*.037));
    }
  }
  for (const a of arms) if (a.near>0) arm(a);
  for (const {x,y,hub} of arms) rotor(ctx,hub,s,view.pitch,Math.sign(x*y)*time*18-az+x+2*y,x>0);
}

// The ground projection helps distinguish altitude changes from motion along Y.
function groundGuide(scene,grid,frame,beam){
  if(!grid?.heights||scene.scale<3)return;
  const {ctx,project,scale}=scene,{cargo}=frame;
  const ground=surface(grid,cargo.x,cargo.y);
  if(!ground||!project(ground).visible)return;
  const dx=beam?2:.5,dy=beam ? .2 : .5;
  const corners=[[-dx,-dy],[dx,-dy],[dx,dy],[-dx,dy]].map(([x,y])=>surface(grid,cargo.x+x,cargo.y+y));
  if(corners.every(Boolean))face(ctx,corners.map(project),'#24373240','#233f3c85',1);
  if(frame.clearance>.2){
    ctx.save();ctx.setLineDash([4,5]);
    trace(scene,[ground,{...cargo,z:cargo.z-dy}],'#fff9dd',1.1,.9);
    ctx.restore();
  }
}

function padMarks(scene,pads){
  if(scene.scale<3)return;
  const {ctx,project}=scene;
  for(const p of pads){
    const at=(x,y)=>project({x:p.x+x,y:p.y+y,z:p.z});
    const a=p.size/2;
    if(!Number.isFinite(a))continue;
    // Clip marks to visible terrain. Lines are a visual ruler, not obstacles.
    const line=(x1,y1,x2,y2,color,width)=>{
      const l=at(x1,y1),r=at(x2,y2);
      if(!l.visible&&!r.visible)return;
      path(ctx,[l,r]);stroke(ctx,color,width);
    };
    const color=p.id==='A'?'#146652':'#b14913';
    for(const i of [-10,-5,0,5,10]){
      line(-a,i,a,i,'#78684936',1);line(i,-a,i,a,'#78684936',1);
    }
    for(const x of [-1,1])for(const y of [-1,1]){
      line(x*14,y*14,x*11,y*14,color,2.5);
      line(x*14,y*14,x*14,y*11,color,2.5);
    }
    const circle=Array.from({length:49},(_,i)=>at(4*Math.cos(TAU*i/48),4*Math.sin(TAU*i/48)));
    if(circle.every(q=>q.visible)){
      path(ctx,circle);stroke(ctx,'#fff8df',Math.max(2,.17*scene.scale));
      stroke(ctx,color,Math.max(1,.07*scene.scale));
    }
  }
}

function labels(scene, pads, frame, beam) {
  const {ctx,project,w,h,view,scale:s}=scene;
  const occupied=[], tags=[];
  // 为整片桨盘、货物和已放好的标签留空。引线在模型下方绘制。
  if (frame) {
    const height=s*(view.exag??1)*Math.cos(view.pitch);
    const reserve=(p,rx,ry,dz=0)=>{
      if (!p) return;
      const {x,y}=project(p);
      occupied.push({x,y:y-dz,rx,ry});
    };
    reserve(frame.drone,Math.max(14,1.83*s),Math.max(14,1.83*s*Math.sin(view.pitch)+.25*height),.25*height);
    const radius=beam?2.02:.71;
    reserve(frame.cargo,Math.max(7,radius*s),Math.max(7,radius*s*Math.sin(view.pitch)+(beam ? .2 : .5)*height));
    if (frame.attached) reserve(frame.hook,5,9);
  }
  ctx.font='bold 13px Arial, sans-serif';
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  for (const pad of pads) {
    const p=project(pad);
    if (!p.visible) continue;
    const start=pad.id==='A', sign=start?-1:1;
    const color=start?'#08734e':'#c45208';
    let tag;
    for (let r=frame?34:48; !tag && r<=Math.hypot(w,h); r+=14) {
      for (const [dx,dy] of [[.8,-.6],[1,0],[.8,.6],[0,-1],[0,1],[-.8,-.6],[-1,0],[-.8,.6]]) {
        const x=clamp(p.x+sign*r*dx,14,w-14), y=clamp(p.y+r*dy,14,h-14);
        if (Math.hypot(x-p.x,y-p.y)<15) continue;
        if (occupied.some(b=>Math.abs(b.x-x)<b.rx+14 && Math.abs(b.y-y)<b.ry+14)) continue;
        tag={x,y,rx:12,ry:12};
        break;
      }
    }
    if (!tag) continue;
    occupied.push(tag);
    path(ctx,[p,tag]);
    stroke(ctx,snow,3);
    stroke(ctx,color,1.5);
    disc(ctx,p,3,color,snow,1.3);
    tags.push({tag,color,id:pad.id});
  }
  for (const {tag,color,id} of tags) {
    disc(ctx,tag,12,ink+'75');
    disc(ctx,tag,10.5,color,snow,1.6);
    ctx.fillStyle=snow;
    ctx.fillText(id,tag.x,tag.y+.7);
  }
}

/** 透明画布与 #map 共用 CSS 尺寸，无内部时钟或历史轨迹状态。 */
export function drawVehicles(canvas,camera,grid,view,frame,config,trail) {
  const w=canvas.clientWidth, h=canvas.clientHeight, dpr=globalThis.window?.devicePixelRatio ?? 1;
  const width=Math.round(w*dpr), height=Math.round(h*dpr);
  if (canvas.width!==width) canvas.width=width;
  if (canvas.height!==height) canvas.height=height;
  if (!width || !height) return;
  const ctx=canvas.getContext('2d');
  ctx.setTransform(width/w,0,0,height/h,0,0);
  ctx.clearRect(0,0,w,h);
  if (!camera) return;
  ctx.lineJoin=ctx.lineCap='round';
  const scene={ctx,view,w,h,scale:camera.scale,project:p=>camera.locate(p)};
  const beam=config?.kind==='beam';
  padMarks(scene,grid?.pads??[]);
  if(frame)groundGuide(scene,grid,frame,beam);
  if (trail?.length>1) trace(scene,trail,'#63eeff',2,2);
  labels(scene,grid?.pads??[],frame,beam);
  if (frame) {
    rig(scene,frame,beam);
    aircraft(scene,frame);
  }
}
