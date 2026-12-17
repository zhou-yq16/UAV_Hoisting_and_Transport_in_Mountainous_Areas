import { aircraftProfile } from './aircraft.mjs';
import { checkMass, geometry, support, surface } from './terrain.mjs';
import { inspectSite } from './rigging.mjs';
import { vegetation } from './vegetation.mjs';

export const DEFAULT_CRUISE_RISE = 30;
export const MAX_AGL = 120;
const HIGH_AGL_COST=.15;
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const directions=[[1,0],[0,1],[-1,0],[0,-1],[1,1],[-1,1],[-1,-1],[1,-1]];
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

function obstacleQuery(grid,config){
  const spacing=32,buckets=new Map(),index=value=>Math.floor(value/spacing),key=(i,j)=>`${i},${j}`;
  if(config.forestCollision&&config.forestVersion===1)for(const tree of vegetation(grid,config).trees){
    const radius=Math.max(tree.radius,tree.trunkRadius);
    for(let i=index(tree.x-radius);i<=index(tree.x+radius);i++)for(let j=index(tree.y-radius);j<=index(tree.y+radius);j++){
      const id=key(i,j);if(!buckets.has(id))buckets.set(id,[]);buckets.get(id).push({tree,radius});
    }
  }
  return (x,y,width,depth)=>{
    const left=x-width/2,right=x+width/2,south=y-depth/2,north=y+depth/2;let top=-Infinity;
    for(let i=index(left);buckets.size&&i<=index(right);i++)for(let j=index(south);j<=index(north);j++)for(const {tree,radius} of buckets.get(key(i,j))??[])
      if(tree.x+radius>=left&&tree.x-radius<=right&&tree.y+radius>=south&&tree.y-radius<=north)top=Math.max(top,tree.z+tree.height);
    return top;
  };
}

/** Plan a terrain-following route. cruiseRise is a preferred AGL; only MAX_AGL is hard. */
export function planRoute(grid,config,start){
  const pads=grid.pads??[],a=pads.find(p=>p.id==='A'),b=pads.find(p=>p.id==='B');
  if(!a||!b||![start?.x,start?.y,start?.z].every(Number.isFinite))throw RangeError('缺少自动任务起点或终点');
  const {kind='box',length=6,mass=20,linearDensity=.05,cruiseRise=DEFAULT_CRUISE_RISE}=config;
  if(!Number.isFinite(cruiseRise)||cruiseRise<1||cruiseRise>MAX_AGL)throw RangeError(`偏好离地高度须为 1–${MAX_AGL} m`);
  const aircraft=aircraftProfile(config.aircraft),site=inspectSite(grid,a.x,a.y,kind);
  if(!site.allowed)throw RangeError(site.reason);
  const cargoRadius=Math.hypot(site.width,site.depth)/2;
  const bridle=kind==='beam'&&config.bridle?Math.max(...site.eyes.map(eye=>Math.hypot(site.hook.x+(config.loadOffset??0)-eye.x,site.hook.y-eye.y,site.hook.z-eye.z))):0;
  const lineSwing=(length+bridle)*Math.sin(15*Math.PI/180)+Math.abs(config.offset??0)+Math.abs(config.loadOffset??0);
  const radius=Math.max(cargoRadius+lineSwing,Math.hypot(...aircraft.footprint)/2)+2;
  const vertical=length+(site.hook.z-site.bottom)+2;
  const desiredAgl=Math.max(cruiseRise,vertical+2),{halfX,halfY,stepX,stepY}=geometry(grid);
  const step=Math.max(8,Math.min(24,Math.min(stepX,stepY)/2),Math.max(halfX,halfY)/100);
  const obstacle=obstacleQuery(grid,config),weight={cargo:mass,rope:length*linearDensity,aircraft};
  const criteria={maxAgl:MAX_AGL,preferredAgl:cruiseRise,desiredAgl,radius,vertical,step,
    costs:{horizontal:1,climb:1.8,descent:.65,highAgl:HIGH_AGL_COST,detour:.12}};

  function sample(x,y,width=2*radius,depth=2*radius){
    const foot=support(grid,x,y,width,depth),center=surface(grid,x,y);if(!foot||!center)return null;
    const obstacleTop=obstacle(x,y,width,depth);
    const minimum=Math.max(foot.bottom+vertical,Number.isFinite(obstacleTop)?obstacleTop+vertical:-Infinity);
    const maxZ=center.z+MAX_AGL;if(minimum>maxZ+1e-7)return null;
    let z=Math.min(maxZ,Math.max(minimum,center.z+desiredAgl));
    if(grid.source!=='synthetic'&&!checkMass(z,weight).allowed){
      if(!checkMass(minimum,weight).allowed)return null;
      z=minimum;
    }
    return {x,y,z,ground:center.z,supportTop:foot.bottom,agl:z-center.z,minimum};
  }
  function profile(from,to){
    const d=distance(from,to),slices=Math.max(1,Math.ceil(d/step)),dx=(to.x-from.x)/slices,dy=(to.y-from.y)/slices;
    const width=2*radius+Math.abs(dx),depth=2*radius+Math.abs(dy),points=[];
    for(let i=0;i<=slices;i++){const p=sample(from.x+i*dx,from.y+i*dy,width,depth);if(!p)return null;points.push(p);}
    return points;
  }
  const from={x:a.x,y:a.y},to={x:b.x,y:b.y};
  const fail=(reason,examined=0)=>({kind:'none',reason,examined,criteria,waypoints:[]});
  if(!sample(from.x,from.y)||!sample(to.x,to.y))return fail(`A 或 B 上空在 ${MAX_AGL} m AGL 内无法满足吊运净空、地形/植被条件或机型限重`);

  function route(kind,path,examined){
    const dense=[];let horizontalDistance=0,climb=0,descent=0,altitudeCost=0;
    for(let i=1;i<path.length;i++){
      const segment=profile(path[i-1],path[i]);if(!segment)return null;
      horizontalDistance+=distance(path[i-1],path[i]);dense.push(...segment.slice(i===1?0:1));
    }
    // Keep each waypoint on its local clearance profile. A fixed descent
    // grade can force a route over a lower destination above the AGL ceiling.
    // The flight controller already limits vertical speed and slows on grades.
    for(let i=1;i<dense.length;i++){
      const dz=dense[i].z-dense[i-1].z;climb+=Math.max(0,dz);descent+=Math.max(0,-dz);
      altitudeCost+=Math.max(0,dense[i].agl-desiredAgl)**2*step;
    }
    const waypoints=[];
    for(let i=0;i<dense.length;i++){
      const p=dense[i],prev=waypoints.at(-1),next=dense[i+1];
      if(!prev||!next||distance(prev,p)>=step*1.8||Math.abs(p.z-prev.z)>.8||Math.abs(next.z-p.z)>.8)
        waypoints.push({x:p.x,y:p.y,z:p.z,agl:p.agl});
    }
    const maxAltitude=Math.max(...dense.map(p=>p.z)),maxAgl=Math.max(...dense.map(p=>p.agl));
    const cost=horizontalDistance+1.8*climb+.65*descent+HIGH_AGL_COST*altitudeCost+.12*Math.max(0,horizontalDistance-distance(from,to));
    return {kind,height:maxAltitude,maxAltitude,maxAgl,horizontalDistance,climb,descent,cost,examined,criteria,
      origin:{x:a.x,y:a.y,z:a.z},waypoints};
  }

  // Keep a safe direct profile as a candidate; compare it with detours when
  // its clearance requirement pushes the aircraft above the preferred AGL.
  const direct=route('direct',[from,to],0);
  // A safe direct line may still force an unnecessary high flight. Search for
  // a terrain-following detour when it rises well above the requested AGL.
  if(direct&&direct.maxAgl<=desiredAgl+2)return direct;

  const minI=Math.ceil((-halfX+radius-from.x)/step),maxI=Math.floor((halfX-radius-from.x)/step);
  const minJ=Math.ceil((-halfY+radius-from.y)/step),maxJ=Math.floor((halfY-radius-from.y)/step);
  const targetI=Math.round((to.x-from.x)/step),targetJ=Math.round((to.y-from.y)/step);
  const lattice=(i,j)=>({x:from.x+i*step,y:from.y+j*step}),id=(i,j)=>`${i},${j}`;
  const open=[{i:0,j:0,p:from,g:0,f:distance(from,to),prev:null}],best=new Map([['0,0',0]]),closed=new Set();let examined=0;
  while(open.length){
    open.sort((u,v)=>u.f-v.f);const current=open.shift(),key=id(current.i,current.j);if(closed.has(key))continue;
    closed.add(key);examined++;
    if(Math.abs(current.i-targetI)<=1&&Math.abs(current.j-targetJ)<=1&&profile(current.p,to)){
      const path=[to];for(let node=current;node;node=node.prev)path.push(node.p);path.reverse();
      const simplified=[path[0]];
      for(let i=1;i<path.length;i++)if(!path[i+1]||!profile(simplified.at(-1),path[i+1]))simplified.push(path[i]);
      const found=route('detour',simplified,examined);
      if(found){
        const lowerFlight=direct&&found.maxAgl+8<direct.maxAgl&&found.cost<direct.cost*1.35;
        return !direct||found.cost<direct.cost||lowerFlight?found:direct;
      }
    }
    for(const [di,dj] of directions){
      const i=current.i+di,j=current.j+dj,k=id(i,j);
      if(i<minI||i>maxI||j<minJ||j>maxJ||closed.has(k))continue;
      const p=lattice(i,j),segment=profile(current.p,p);if(!segment)continue;
      let up=0,down=0,high=0;
      for(let n=1;n<segment.length;n++){
        const dz=segment[n].z-segment[n-1].z;up+=Math.max(0,dz);down+=Math.max(0,-dz);
        high+=Math.max(0,segment[n].agl-desiredAgl)**2*step;
      }
      const horizontalCost=distance(current.p,p),g=current.g+horizontalCost+1.8*up+.65*down+HIGH_AGL_COST*high+.12*Math.max(0,horizontalCost-distance(from,to)/Math.max(1,targetI));
      if(g>=(best.get(k)??Infinity))continue;
      best.set(k,g);open.push({i,j,p,g,f:g+distance(p,to),prev:current});
    }
  }
  if(direct)return direct;
  return fail(`在当前地形窗口内找不到满足吊运净空、机型限重和 ${MAX_AGL} m AGL 硬约束的路线`,examined);
}
