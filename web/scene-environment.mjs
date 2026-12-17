import {createWind,windArrows,windLayers,windVector} from './core/wind.mjs';
import {geometry,surface} from './core/terrain.mjs';
import {vegetation} from './core/vegetation.mjs';
import {add,clamp,point} from './scene-camera.mjs';
import {rgb,tint} from './scene-raster.mjs';

// Orthographic editor: the offsets are in metres, before sampling the DEM and wind.
export function environmentVectors(grid,wind,t,options={}){
  return windArrows(grid,wind,t,{...options,stagger:true});
}

const foliage={fir:rgb(37,87,73),pine:rgb(56,104,72),broadleaf:rgb(92,128,60)};
const bark=rgb(103,74,49);
function haze(color,depth){
  const t=clamp((depth-40)/1450,0,.91),s=1-t;
  return rgb((color&255)*s+213*t,(color>>>8&255)*s+230*t,(color>>>16&255)*s+232*t);
}

// Only the visual LOD groups trees. Every representative is an actual tree.
function tilesFor(trees){
  const groups=new Map();
  for(const p of trees){
    const x=Math.floor(p.x/64)*64+32,y=Math.floor(p.y/64)*64+32,key=x+65536*y;
    let tile=groups.get(key);
    if(!tile){
      tile={x,y,low:Infinity,high:-Infinity,trees:[],stands:[]};groups.set(key,tile);
    }
    tile.trees.push(p);
    tile.low=Math.min(tile.low,p.z);tile.high=Math.max(tile.high,p.z+p.height);
    const i=(p.x>x?1:0)+(p.y>y?2:0);
    if(!tile.stands[i]||p.height>tile.stands[i].height)tile.stands[i]=p;
  }
  for(const tile of groups.values()){
    tile.z=(tile.low+tile.high)/2;
    tile.radius=Math.hypot(50,(tile.high-tile.low)/2);
    tile.stands=tile.stands.filter(Boolean);
  }
  return Array.from(groups.values());
}

// Faceted, world-oriented whorls. Different waist heights give pointed firs,
// raised, open pines and a rounder deciduous canopy.
function closeTree(r,p,color,detail){
  const {x,y,z,shade,kind,radius,crownBase}=p;
  const base=z+crownBase,h=p.height-crownBase,n=detail?8:5;
  function whorl(cx,cy,low,waist,tip,width,paint){
    const a=point(cx,cy,low),b=point(cx,cy,tip);
    let start,prev;
    for(let i=0;i<=n;i++){
      const angle=2*Math.PI*(i/n+shade),u=Math.cos(angle),v=Math.sin(angle);
      const w=width*(.94+.06*Math.sin(3*angle+shade));
      const next=i===n?start:point(cx+w*u,cy+w*v,waist+w*.08*Math.sin(5*angle));
      if(i){
        r.tri(a,next,prev,tint(paint,.66));
        r.tri(b,prev,next,tint(paint,1-.21*u-.16*v));
      }else start=next;
      prev=next;
    }
  }
  if(kind==='fir'){
    const count=detail?3:2;
    for(let i=0;i<count;i++){
      const t=i/(count-1);
      whorl(x,y,base+h*.48*t,base+h*(.07+.48*t),base+h*(.63+.37*t),
        radius*(1-.46*t),tint(color,.91+.2*t));
    }
  }else{
    const pine=kind==='pine';
    whorl(x,y,base,base+h*(pine?.26:.48),base+h,radius,color);
    if(detail||!pine)for(let i=0;i<3;i++){
      const angle=(shade+i/3)*Math.PI*2,t=(pine?.12:.29)+.12*i;
      whorl(x+.47*radius*Math.cos(angle),y+.47*radius*Math.sin(angle),
        base+h*(t-(pine?.1:.22)),base+h*t,base+h*(t+(pine?.53:.4)),radius*.53,tint(color,.86+i*.1));
    }
  }
}

function paintTrees(r,cam,tiles){
  const s={};
  for(const tile of tiles){
    if(!r.inView(tile,tile.radius))continue;
    const scale=cam.focal*r.project(tile,s).q;
    const merge=scale*64<24;
    for(const p of merge?tile.stands:tile.trees){
      if(!r.inView(p,p.height))continue;
      const view=r.project(p,s),pixels=cam.focal*view.q;
      const color=haze(tint(foliage[p.kind],.83+.35*p.shade),view.z);
      const size=pixels*p.height,tip=point(p.x,p.y,p.z+p.height);
      const base=point(p.x,p.y,p.z+p.crownBase);
      if(merge||size<7){
        const width=merge?clamp(pixels*11,1.3,5):Math.max(1.25,1.7*p.radius*pixels);
        const mid=point(p.x,p.y,(base.z+tip.z)*.5);
        if(r.visible(r.project(tip,s)))r.line(base,mid,color,width);
        continue;
      }
      if(size>=12)r.line(p,base,haze(bark,view.z),Math.max(1,pixels*p.trunkRadius*2));
      if(size>=34){closeTree(r,p,color,size>=78);continue;}
      // Small crowns keep a three-dimensional footprint even directly overhead.
      const z=base.z+(p.height-p.crownBase)*(p.kind==='broadleaf'?.43:.15);
      const x=cam.right.x*p.radius,y=cam.right.y*p.radius;
      const left=point(p.x-x,p.y-y,z),right=point(p.x+x,p.y+y,z);
      if(size<12&&cam.forward.z>-.5){
        r.tri(tip,left,right,color);r.tri(base,left,right,tint(color,.8));continue;
      }
      const front=point(p.x+y,p.y-x,z),back=point(p.x-y,p.y+x,z);
      const shadow=tint(color,.75);
      r.tri(base,front,left,shadow);r.tri(base,front,right,shadow);
      r.tri(tip,front,left,color);r.tri(tip,front,right,tint(color,.8));
      r.tri(tip,back,right,color);r.tri(tip,back,left,tint(color,1.12));
    }
  }
}

// Bounds of the truncated view pyramid along one world axis. Each successive
// depth band doubles grid spacing, keeping the projected pitch within 2:1.
function band(cam,axis,near,far){
  const spread=(Math.abs(cam.right[axis])*cam.w+Math.abs(cam.up[axis])*cam.h)/(2*cam.focal);
  const a=cam.forward[axis]-spread,b=cam.forward[axis]+spread;
  return [cam.eye[axis]+a*(a<0?far:near),cam.eye[axis]+b*(b<0?near:far)];
}
// Cache only fixed ground heights in small world tiles. Depth, occlusion and
// wind always use the current frame. The layer index fixes the grid phase.
function groundTiles(grid){
  const cache=new Map();
  return (i,j,spacing,k,dx,dy)=>{
    const key=`${spacing}/${k}/${i}/${j}`;
    let tile=cache.get(key);
    if(tile)return tile;
    const heights=new Float64Array(64);
    let min=Infinity,max=-Infinity;
    for(let b=0;b<8;b++)for(let a=0;a<8;a++){
      const p=surface(grid,(i+a+dx)*spacing,(j+b+dy)*spacing);
      heights[b*8+a]=p?.z??NaN;
      if(p){min=Math.min(min,p.z);max=Math.max(max,p.z);}
    }
    tile={heights,min,max};
    if(cache.size>=4096)cache.delete(cache.keys().next().value);
    cache.set(key,tile);
    return tile;
  };
}
function visibleSamples(grid,r,cam,layers,density,tileAt){
  const {halfX,halfY}=geometry(grid),{w,h,focal}=cam;
  const pitch=Math.max(82/Math.sqrt(density),Math.sqrt(w*h/300));
  const cols=Math.ceil(w/pitch),rows=Math.ceil(h/pitch),slots=new Array(cols*rows);
  const screen={},p=point(0,0,0);
  for(let spacing=.125;spacing<=16384;spacing*=2){
    const near=spacing*focal/pitch,far=near*2;
    const [x0,x1]=band(cam,'x',near,far),[y0,y1]=band(cam,'y',near,far),[z0,z1]=band(cam,'z',near,far);
    const l=Math.max(-halfX,x0)/spacing,u=Math.min(halfX,x1)/spacing;
    const b=Math.max(-halfY,y0)/spacing,v=Math.min(halfY,y1)/spacing;
    if(l>u||b>v)continue;
    for(let k=0;k<layers.length;k++){
      const {level,dx,dy}=layers[k];
      if(level===0||grid.min+level>z1||grid.max+level<z0)continue;
      const left=Math.floor((l-dx)/8)*8,bottom=Math.floor((b-dy)/8)*8;
      for(let j=bottom;j<=v-dy;j+=8)for(let i=left;i<=u-dx;i+=8){
        const tile=tileAt(i,j,spacing,k,dx,dy);
        if(tile.min+level>z1||tile.max+level<z0)continue;
        for(let m=0;m<64;m++){
          p.z=tile.heights[m]+level;
          if(!(p.z>=z0&&p.z<=z1))continue;
          p.x=(i+(m&7)+dx)*spacing;p.y=(j+(m>>3)+dy)*spacing;
          const s=r.project(p,screen);
          if(s.z<near||s.z>=far||s.x<0||s.x>=w||s.y<0||s.y>=h||!r.visible(s))continue;
          const x=s.x*cols/w,y=s.y*rows/h,c=Math.floor(x),row=Math.floor(y),index=row*cols+c;
          // Rotate first choice across cells. When a layer leaves the frustum
          // the other visible levels can still use the full screen.
          const score=(x-c-.5)**2+(y-row-.5)**2+((c+row*3)%layers.length===k?0:.32);
          if(!slots[index]||slots[index].score>score)
            slots[index]={...p,level,score,depth:s.z,sx:s.x,sy:s.y};
        }
      }
    }
  }
  const chosen=[];
  for(const p of slots){
    if(!p||chosen.some(q=>(q.sx-p.sx)**2+(q.sy-p.sy)**2<(.42*pitch)**2))continue;
    chosen.push(p);
  }
  return {chosen,pitch};
}

export function environment(grid){
  const tileAt=groundTiles(grid);
  let wind,settings,forest,tiles;
  return function paint(r,cam,frame,config,options){
    if(options.trees){
      const next=vegetation(grid,config);
      if(next!==forest){forest=next;tiles=tilesFor(next.trees);}
      paintTrees(r,cam,tiles);
    }
    if(!options.arrows)return 0;
    const layers=windLayers(options.levels??[options.layer??10]);
    if(!layers.length||(!config.windX&&!config.windY))return 0;
    const key=[config.windX,config.windY,config.gust,config.seed,config.shear,config.terrainWind,
      config.temperatureC,config.seaLevelPressurePa].join('/');
    if(settings!==key){wind=createWind(grid,config);settings=key;}
    const density=clamp(options.density??1,.5,2);
    const {chosen,pitch}=visibleSamples(grid,r,cam,layers,density,tileAt);
    let count=0;
    for(const sample of chosen){
      const p=windVector(wind,frame.time??0,sample);
      if(p.speed<.001)continue;
      const length=pitch*clamp(.19+.032*p.speed,.2,.6)*sample.depth/cam.focal;
      const end=add(p,point(p.vx,p.vy,p.vz),length/p.speed);
      r.arrow(p,end,p.speed>8?rgb(255,157,60):rgb(89,211,255),1.8);
      count++;
    }
    return count;
  };
}
