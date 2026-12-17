import {aircraftProfile} from './aircraft.mjs';
import {geometry, surface} from './terrain.mjs';
import {add, dot, rotate, sub, vec} from './rigid.mjs';
import {treePoints} from './wind.mjs';

// Version 1. Random access by world cell keeps edits to a pad or a mask local.
function random(i,j,seed){
  let h=Math.imul(i,0x1f123bb5)+Math.imul(j,0x5f356495)+seed;
  h=Math.imul(h^(h>>>16),0x7feb352d);
  h=Math.imul(h^(h>>>15),0x846ca68b);
  return ((h^(h>>>16))>>>0)/4294967296;
}
function noise(x,y,seed){
  const i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j;
  const a=u*u*(3-2*u),b=v*v*(3-2*v);
  return (1-b)*((1-a)*random(i,j,seed)+a*random(i+1,j,seed))+
    b*((1-a)*random(i,j+1,seed)+a*random(i+1,j+1,seed));
}
function generate(grid,seed,density){
  const {halfX,halfY}=geometry(grid),trees=[];
  const nx=Math.ceil(halfX/10),ny=Math.ceil(halfY/10);
  if(!Number.isFinite(nx+ny)||nx<0||ny<0||(2*nx+1)*(2*ny+1)>2000000)
    throw RangeError('植被地形范围无效或过大');
  if(!density)return trees;
  for(let j=-ny;j<=ny;j++)for(let i=-nx;i<=nx;i++){
    const x=i*10+8*random(i,j,seed+1)-4,y=j*10+8*random(i,j,seed+2)-4;
    if(Math.abs(x)>halfX||Math.abs(y)>halfY)continue;
    const wet=.74*noise(x/126,y/126,seed+11)+.26*noise(x/37,y/37,seed+12);
    const chance=.012+Math.max(0,wet-.47)*1.85;
    if(random(i,j,seed+3)>=chance*density)continue;
    const ground=surface(grid,x,y);
    if(!ground||ground.slope>48)continue;
    const type=.6*noise(x/95,y/95,seed+13)+.4*random(i,j,seed+4);
    const kind=type<.45?'fir':type<.59?'pine':'broadleaf';
    const height=(5+9*random(i,j,seed+5))*(kind==='fir'?1.18:kind==='pine'?1:.86);
    const radius=height*((kind==='fir'?.13:kind==='pine'?.18:.25)+.07*random(i,j,seed+6));
    if(grid.pads?.some(p=>Math.max(Math.abs(x-p.x),Math.abs(y-p.y))<=
        (p.size??30)/2+(p.transition??15)+radius))continue;
    const crownBase=height*((kind==='fir'?.14:kind==='pine'?.37:.25)+.15*random(i,j,seed+7));
    trees.push({x,y,z:ground.z,height,radius,crownBase,trunkRadius:.055+.011*height,
      kind,shade:random(i,j,seed+8)});
  }
  return trees;
}

// Minimum horizontal distance on the part of a segment inside a height slab.
function crosses(a,b,p,lo,hi,radius){
  if(Math.max(a.z,b.z)<lo||Math.min(a.z,b.z)>hi)return false;
  const x=a.x-p.x,y=a.y-p.y,dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
  const start=dz?Math.max(0,((dz>0?lo:hi)-a.z)/dz):0;
  const end=dz?Math.min(1,((dz>0?hi:lo)-a.z)/dz):1;
  const t=Math.max(start,Math.min(end,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));
  return (x+t*dx)**2+(y+t*dy)**2<=radius**2;
}

// The projection of a box clipped to [lo,hi] is convex. Its boundary consists
// of original edges and chords between edge cuts on each cap. The only other
// case is the cylinder axis itself passing through the box.
function orientedBox(center,q,half){
  const axes=[vec(1),vec(0,1),vec(0,0,1)].map(v=>rotate(q,v));
  const corners=Array.from({length:8},(_,i)=>add(center,rotate(q,
    vec(...half.map((s,k)=>i&(1<<k)?s:-s)))));
  return (p,lo,hi,radius)=>{
    const delta=sub(p,center);
    let t0=lo-p.z,t1=hi-p.z;
    for(let k=0;k<3;k++){
      const a=dot(delta,axes[k]),b=axes[k].z,h=half[k];
      if(Math.abs(b)<1e-12){if(Math.abs(a)>h){t0=Infinity;break;}}
      else{
        const u=(-h-a)/b,v=(h-a)/b;
        t0=Math.max(t0,Math.min(u,v));t1=Math.min(t1,Math.max(u,v));
      }
    }
    if(t0<=t1)return true;
    const caps=[[],[]];
    for(let i=0;i<8;i++)for(const bit of [1,2,4]){
      if(i&bit)continue;
      const a=corners[i],b=corners[i|bit];
      if(crosses(a,b,p,lo,hi,radius))return true;
      if(a.z===b.z)continue;
      for(let k=0;k<2;k++){
        const z=k?hi:lo,t=(z-a.z)/(b.z-a.z);
        if(t<0||t>1)continue;
        const cut=vec(a.x+t*(b.x-a.x),a.y+t*(b.y-a.y),z);
        for(const other of caps[k])if(crosses(cut,other,p,lo,hi,radius))return true;
        caps[k].push(cut);
      }
    }
    return false;
  };
}

function detector(grid,trees){
  const {halfX,halfY}=geometry(grid),size=32;
  const cols=Math.floor(2*halfX/size)+1,rows=Math.floor(2*halfY/size)+1;
  const col=x=>Math.floor((x+halfX)/size),row=y=>Math.floor((y+halfY)/size);
  const cells=new Array(rows*cols);
  let reach=0;
  for(const p of trees){
    reach=Math.max(reach,p.radius);
    (cells[row(p.y)*cols+col(p.x)]??=[]).push(p);
  }
  function query(a,b,pad,hit){
    const l=Math.min(a.x,b.x)-pad,r=Math.max(a.x,b.x)+pad;
    const s=Math.min(a.y,b.y)-pad,n=Math.max(a.y,b.y)+pad;
    const low=Math.min(a.z,b.z)-pad,high=Math.max(a.z,b.z)+pad;
    const right=Math.min(cols-1,col(r+reach)),top=Math.min(rows-1,row(n+reach));
    for(let j=Math.max(0,row(s-reach));j<=top;j++)for(let i=Math.max(0,col(l-reach));i<=right;i++){
      const cell=cells[j*cols+i];
      if(!cell)continue;
      for(const p of cell){
        const {x,y,z,height,radius,crownBase,trunkRadius}=p;
        if(z>high||z+height<low||x<l-radius||x>r+radius||y<s-radius||y>n+radius)continue;
        if(low<=z+crownBase&&hit(p,z,z+crownBase,trunkRadius))return '树干';
        if(high>=z+crownBase&&hit(p,z+crownBase,z+height,radius))return '树冠';
      }
    }
    return '';
  }
  function body(center,q,half){
    let box;
    return query(center,center,Math.hypot(...half),(p,lo,hi,r)=>{
      box??=orientedBox(center,q,half);
      return box(p,lo,hi,r);
    });
  }
  function segment(a,b,r){
    return query(a,b,r,(p,lo,hi,radius)=>crosses(a,b,p,lo-r,hi+r,radius+r));
  }
  function line(nodes,r,cut){
    for(let i=1;i<nodes.length;i++){
      if(i-1===cut)continue;
      const hit=segment(nodes[i-1],nodes[i],r);
      if(hit)return hit;
    }
    return '';
  }
  let profileId,footprint;
  return function collision(frame,config={}){
    const {drone,cargo,nodes,hook,attached=true,yaw=0,cargoQ=[0,0,0,1]}=frame;
    const beam=config.kind==='beam';
    if(drone){
      const q=frame.droneQ??[0,0,-Math.sin(yaw/2),Math.cos(yaw/2)];
      const aircraft=config.aircraft??'fc100';
      if(typeof aircraft==='string'&&aircraft!==profileId){
        footprint=aircraftProfile(aircraft).footprint;profileId=aircraft;
      }
      const [width,depth]=aircraft.footprint??footprint;
      const hit=body(drone,q,[width/2,depth/2,.44]);
      if(hit)return `机体与植被碰撞（${hit}）`;
    }
    if(cargo){
      const hit=body(cargo,cargoQ,beam?[2,.2,.2]:[.5,.5,.5]);
      if(hit)return `载荷与植被碰撞（${hit}）`;
    }
    if(attached){
      const rope=nodes?.length>1?nodes:drone&&hook?[drone,hook]:[];
      const radius=(config.diameter??.008)/2;
      const main=line(rope,radius,frame.breakIndex);
      if(main)return `主索与植被碰撞（${main}）`;
      if(frame.branches){
        for(const branch of frame.branches){
          if(branch.broken)continue;
          const hit=line(branch.nodes,radius);
          if(hit)return `吊带与植被碰撞（${hit}）`;
        }
      }else if(beam&&cargo&&hook){
        for(const x of [-1.2,1.2]){
          const hit=segment(hook,add(cargo,rotate(cargoQ,vec(x,0,.23))),radius);
          if(hit)return `吊带与植被碰撞（${hit}）`;
        }
      }
    }
    return '';
  };
}

// Task grids are immutable. Retain at most the last forest per live grid.
const cache=new WeakMap();
export function vegetation(grid,config={}){
  const {forestVersion:version=0,forestSeed=73,forestDensity:density=1}=config;
  const seed=version===0?(config.seed??1):forestSeed;
  if(![0,1].includes(version)||!Number.isSafeInteger(seed)||!Number.isFinite(density)||density<0)
    throw RangeError('植被版本、种子或密度无效');
  const last=cache.get(grid);
  if(last&&last.version===version&&last.seed===seed&&last.density===density)return last.value;
  const trees=version===1?generate(grid,seed,density):treePoints(grid,{seed,spacing:38}).map(p=>({
    ...p,radius:p.height*.19,crownBase:p.height*.18,trunkRadius:.115,kind:'fir',shade:.5}));
  const collision=version===1&&trees.length?detector(grid,trees):()=>'';
  const value={trees,collision};
  cache.set(grid,{version,seed,density,value});
  return value;
}
