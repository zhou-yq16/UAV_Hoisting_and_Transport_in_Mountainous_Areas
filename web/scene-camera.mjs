import {surface} from './core/terrain.mjs';

export const clamp=(v,l,h)=>Math.max(l,Math.min(v,h));
export const point=(x,y,z)=>({x,y,z});
export const add=(a,b,t=1)=>point(a.x+b.x*t,a.y+b.y*t,a.z+b.z*t);
export const diff=(a,b)=>point(a.x-b.x,a.y-b.y,a.z-b.z);
export const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
export const cross=(a,b)=>point(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);
export const norm=a=>Math.hypot(a.x,a.y,a.z);
export const unit=a=>{const n=norm(a)||1;return point(a.x/n,a.y/n,a.z/n);};

// Body axes are right, nose, up. Legacy yaw increases clockwise from north.
export function axes(q,yaw=0){
  const [x,y,z,w]=q??[0,0,-Math.sin(yaw/2),Math.cos(yaw/2)];
  const s=2/(x*x+y*y+z*z+w*w||1);
  return [point(1-s*(y*y+z*z),s*(x*y+w*z),s*(x*z-w*y)),
    point(s*(x*y-w*z),1-s*(x*x+z*z),s*(y*z+w*x)),
    point(s*(x*z+w*y),s*(y*z-w*x),1-s*(x*x+y*y))];
}
export function transform(center,[r,f,u]){
  return (x,y,z)=>point(center.x+r.x*x+f.x*y+u.x*z,center.y+r.y*x+f.y*y+u.y*z,center.z+r.z*x+f.z*y+u.z*z);
}

export function tiltLimits(mode){
  const top=['top','north','route'].includes(mode);
  const base=top ? Math.PI/2 : mode==='cargo' ? .69 : mode==='fpv' ? .18 : .34;
  return {base,min:(mode==='fpv'?-1.35:.045)-base,max:Math.PI/2-base};
}
// Derive the pose from the current sample, including when seeking backwards.
// No threshold, timer or history-dependent smoothing between input and camera.
export function camera(grid,frame,config,mode,control,w,h,plan){
  const {drone:d,cargo:c=d,yaw=0}=frame;
  const {turn=0,tilt=0,zoom=1}=control;
  let focal=h*1.04, eye, right, forward, target;
  const length=config.length??norm(diff(d,c));
  const top=mode==='top'||mode==='north', route=mode==='route';
  const limits=tiltLimits(mode);
  let pitch=limits.base+clamp(tilt,limits.min,limits.max);
  if(mode==='fpv'){
    const [r,f,u]=axes(frame.droneQ,yaw);
    eye=add(add(d,f,.65),u,.02);
    right=add(add(point(0,0,0),r,Math.cos(turn)),f,-Math.sin(turn));
    const front=cross(u,right);
    forward=add(add(point(0,0,0),front,Math.cos(pitch)),u,-Math.sin(pitch));
    focal=h*.83/zoom;
  }else{
    const angle=turn+((mode==='chase'||mode==='top')?yaw:mode==='orbit'?-.68:mode==='cargo'?.55:0);
    right=point(Math.cos(angle),-Math.sin(angle),0);
    const along=point(-right.y,right.x,0);
    target=add(d,diff(c,d),.44);
    let distance=Math.max(9.5,length*1.52+3.4,6*h/w);
    if(top){target=d;distance=Math.max(12,length+8);}
    if(mode==='cargo'){target=c;distance=Math.max(6,config.kind==='beam'?6.5*h/w:3*h/w);}
    if(route){
      const [a=d,b=c]=grid.pads??[];
      target=add(a,diff(b,a),.5);
      const delta=diff(b,a);
      distance=1.18*Math.max((Math.abs(dot(delta,right))+40)*h/w,Math.abs(dot(delta,along))+40)+Math.abs(delta.z)/2+length+8;
      if(plan?.length){
        const bounds=[a,b,...plan];
        const xs=bounds.map(p=>dot(p,right)), ys=bounds.map(p=>dot(p,along));
        const left=Math.min(...xs), east=Math.max(...xs), south=Math.min(...ys), north=Math.max(...ys);
        const bottom=Math.min(...bounds.map(p=>p.z)), top=Math.max(...bounds.map(p=>p.z));
        target=add(add(point(0,0,(bottom+top)/2),right,(left+east)/2),along,(south+north)/2);
        distance=Math.max(distance,1.18*Math.max((east-left+40)*h/w,north-south+top-bottom+40)+length+8);
      }
    }
    distance*=zoom;
    // Lift steep-slope sight lines, keeping the focus and orbit radius fixed.
    for(let i=1;i<=12 && pitch<1.57;i++){
      const r=distance*i/12, p=add(target,along,-r*Math.cos(pitch));
      const ground=surface(grid,p.x,p.y);
      if(ground)pitch=Math.max(pitch,Math.asin(clamp((ground.z+.65*i/12-target.z)/r,0,1)));
    }
    forward=point(along.x*Math.cos(pitch),along.y*Math.cos(pitch),-Math.sin(pitch));
    eye=add(target,forward,-distance);
  }
  return {eye,target,forward,right,up:cross(right,forward),focal,w,h,mode};
}
