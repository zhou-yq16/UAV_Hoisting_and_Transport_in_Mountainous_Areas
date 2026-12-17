import {clearance,projectedPath} from './scene-paths.mjs';
import {vegetation} from './core/vegetation.mjs';
import {surface} from './core/terrain.mjs';
import {environment} from './scene-environment.mjs';
import {camera,clamp,point,axes,transform,tiltLimits} from './scene-camera.mjs';
import {raster,rgb,terrainMesh} from './scene-raster.mjs';
import {vehicles} from './scene-models.mjs';

function markings(r,grid){
  const labels=[];
  for(const p of grid.pads??[]){
    const color=p.id==='A'?rgb(20,155,105):rgb(241,112,30);
    const at=(x,y)=>point(p.x+x,p.y+y,p.z+.022);
    const k=p.size*.5-.25;
    // Five-metre alignment grid. Keep it beneath the ring and boundary.
    if(r.project(p).q>1/110){
      for(let j=-10;j<=10;j+=5){
        const faint=rgb(194,171,129);
        r.line(at(j,-k),at(j,k),faint,1);
        r.line(at(-k,j),at(k,j),faint,1);
      }
    }
    for(const s of [-1,1]){
      r.line(at(s*k,-k),at(s*k,k),color,3,.0001);
      r.line(at(-k,s*k),at(k,s*k),color,3,.0001);
      for(let j=-10;j<=10;j+=5){
        r.line(at(j,s*k),at(j,s*(k-.8)),color,2);
        r.line(at(s*k,j),at(s*(k-.8),j),color,2);
      }
    }
    for(const sx of [-1,1])for(const sy of [-1,1]){
      const x=sx*(k-.7),y=sy*(k-.7);
      r.line(at(x,y),at(x-2*sx,y),color,5,.0003);
      r.line(at(x,y),at(x,y-2*sy),color,5,.0003);
    }
    let last=at(2.4,0);
    for(let i=1;i<=48;i++){
      const p=at(2.4*Math.cos(i*Math.PI/24),2.4*Math.sin(i*Math.PI/24));
      r.line(last,p,color,2);last=p;
    }
    labels.push({id:p.id,anchors:[[-3,3],[3,3],[-3,-3],[3,-3]].map(([x,y])=>r.project(at(x,y)))});
  }
  return labels;
}
// A vertical footprint on the actual task surface gives a height reference
// when lining up. Omit triangles crossing NoData. It never feeds the solver.
function footprint(r,grid,frame,config){
  const c=frame.cargo;
  if(!c)return;
  const base=surface(grid,c.x,c.y);
  if(!base||!r.inView(base,2.4))return;
  const beam=config.kind==='beam',w=beam?2:.5,h=beam?.2:.5;
  const world=transform(c,axes(frame.cargoQ));
  const foot=(x,y)=>{
    const p=world(x,y,-h),ground=surface(grid,p.x,p.y);
    if(ground)return point(p.x,p.y,ground.z+.009);
  };
  const a=foot(-w,-h),b=foot(w,-h),d=foot(-w,h),e=foot(w,h);
  if(!a||!b||!d||!e)return;
  const shade=rgb(114,112,85);
  r.tri(a,b,e,shade);r.tri(a,e,d,shade);
  for(const p of [a,b,d,e])r.line(p,p,rgb(252,223,137),3,.0002);
}
function annotate(ctx,r,labels,mode,w,h){
  for(const {id,anchors} of labels){
    const p=anchors.find(a=>a.x>14&&a.x<w-14&&a.y>31&&a.y<h&&r.visible(a,.004)&&
      r.visible({...a,y:a.y-17},.004));
    if(!p)continue;
    ctx.fillStyle=id==='A'?'#087558':'#c3510d';ctx.strokeStyle='#fff';ctx.lineWidth=2;
    ctx.beginPath();ctx.arc(p.x,p.y-17,11,0,Math.PI*2);ctx.fill();ctx.stroke();
    ctx.fillStyle='#fff';ctx.font='bold 14px sans-serif';ctx.textAlign='center';ctx.fillText(id,p.x,p.y-12);
  }
  if(mode==='fpv'){
    ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.beginPath();
    for(const s of [-1,1]){ctx.moveTo(w/2+5*s,h/2);ctx.lineTo(w/2+19*s,h/2);}
    ctx.stroke();
  }
}

export function createScene(canvas,redraw){
  const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  const controller=new AbortController(),stats={frames:0};
  let paintEnvironment,r,mesh,source,last,drag,mode,request=0,controls={};
  function invalidate(){
    if(!last||request||controller.signal.aborted)return;
    request=requestAnimationFrame(()=>{request=0;if(redraw)redraw();else draw(...last);});
  }
  function reset(){controls={};drag=null;invalidate();}
  const resize=typeof ResizeObserver==='function'?new ResizeObserver(()=>{
    if(canvas.clientWidth!==stats.width||canvas.clientHeight!==stats.height)invalidate();
  }):null;
  resize?.observe(canvas);
  function on(event,fn){canvas.addEventListener(event,fn,{signal:controller.signal,passive:false});}
  on('pointerdown',e=>{
    if(e.button!==0||drag)return;
    canvas.setPointerCapture(e.pointerId);drag={id:e.pointerId,x:e.clientX,y:e.clientY};e.preventDefault();
  });
  on('pointermove',e=>{
    if(drag?.id!==e.pointerId)return;
    const p=controls[mode]??={};
    p.turn=(p.turn??0)+(drag.x-e.clientX)*.006;
    const {min,max}=tiltLimits(mode);
    p.tilt=clamp((p.tilt??0)+(drag.y-e.clientY)*.005,min,max);
    drag.x=e.clientX;drag.y=e.clientY;invalidate();
  });
  on('lostpointercapture',e=>{if(e.pointerId===drag?.id)drag=null;});
  on('dblclick',reset);
  on('wheel',e=>{
    e.preventDefault();const p=controls[mode]??={};
    p.zoom=clamp((p.zoom??1)*Math.exp(clamp(e.deltaY*(e.deltaMode?16:1)*.0014,-.5,.5)),.27,mode==='fpv'?2:8);
    invalidate();
  });
  function draw(grid,frame,config={},trail=[],options={}){
    if(!grid||!frame?.drone||controller.signal.aborted)return;
    const start=performance.now();
    last=[grid,frame,config,trail,options];mode=options.camera??'chase';
    if(request){cancelAnimationFrame(request);request=0;}
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(!width||!height)return;
    const ratio=Math.min(1,Math.sqrt(880000/(width*height)));
    const w=Math.max(1,Math.round(width*ratio)),h=Math.max(1,Math.round(height*ratio));
    if(!r||canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;r=raster(ctx,w,h);}
    if(source!==grid){mesh=terrainMesh(grid);paintEnvironment=environment(grid);source=grid;}
    const cam=camera(grid,frame,config,mode,controls[mode]??{},w,h,options.plan);
    r.begin(cam);r.terrain(mesh);
    const labels=markings(r,grid);
    footprint(r,grid,frame,config);
    stats.arrows=paintEnvironment(r,cam,frame,config,options);
    const clear=clearance(grid,frame,config,options.trees?vegetation(grid,config).trees:null);
    vehicles(r,cam,frame,config,options,clear);
    if(options.plan?.length>1){
      r.stroke(projectedPath(r,options.plan,cam.focal,clear),rgb(214,156,255),2.2,rgb(87,44,130));
    }
    if(options.reference?.length>1){
      r.stroke(projectedPath(r,options.reference,cam.focal,clear),rgb(255,211,92),2.1,rgb(112,82,20));
    }
    if(options.trail!==false&&trail?.length){
      const paths=Array.isArray(trail[0])?trail:[trail];
      for(const path of paths)r.stroke(projectedPath(r,path,cam.focal,clear),rgb(82,235,248),1.9,rgb(28,104,117));
    }
    r.present();annotate(ctx,r,labels,mode,w,h);
    Object.assign(stats,{frames:stats.frames+1,ms:performance.now()-start,w,h,width,height,camera:cam});
  }
  function destroy(){
    resize?.disconnect();controller.abort();
    if(request)cancelAnimationFrame(request);
    last=source=mesh=paintEnvironment=r=null;
  }
  return {draw,reset,destroy,stats};
}
