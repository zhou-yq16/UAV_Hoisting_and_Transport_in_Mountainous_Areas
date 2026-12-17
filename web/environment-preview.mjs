import {vegetation} from './core/vegetation.mjs';
import {createWind} from './core/wind.mjs';
import {environmentVectors} from './scene-environment.mjs';

const forestViews=new WeakMap(), winds=new WeakMap();
const leaves={fir:['#184c43','#397964'],pine:['#245743','#57915e'],broadleaf:['#38683d','#80a94f']};
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b));

// Accumulate visible stands into a small coverage texture. A separable tent
// kernel joins nearby crowns without painting an opaque dot for each tree.
function canopy(camera,cells,cols,rows,cell,pads){
  const cover=new Float32Array(cols*rows);
  for(const [index,p] of cells){
    if(!camera.visibleAt(p.x,p.y,p.depth))continue;
    const col=index%cols,row=Math.floor(index/cols);
    for(let j=Math.max(0,row-2);j<=Math.min(rows-1,row+2);j++){
      for(let i=Math.max(0,col-2);i<=Math.min(cols-1,col+2);i++){
        cover[j*cols+i]+=p.count*(3-Math.abs(i-col))*(3-Math.abs(j-row));
      }
    }
  }
  const mask=typeof OffscreenCanvas==='function'?new OffscreenCanvas(cols,rows):document.createElement('canvas');
  mask.width=cols;mask.height=rows;
  const ctx=mask.getContext('2d'),image=ctx.createImageData(cols,rows),data=image.data;
  // Normalise for the area a cell covers on the ground and the kernel sum.
  const weight=clamp(25*camera.scale**2,.04,5)/81;
  for(let k=0;k<cover.length;k++){
    const density=cover[k]*weight;
    if(density<.04)continue;
    const x=(k%cols+.5)*cell,y=(Math.floor(k/cols)+.5)*cell;
    const world=camera.rasterGround(x,y);
    if(!world||pads?.some(p=>Math.max(Math.abs(world[0]-p.x),Math.abs(world[1]-p.y))<=(p.size??30)/2))continue;
    data[4*k]=27;data[4*k+1]=89;data[4*k+2]=60;
    data[4*k+3]=114*(1-Math.exp(-density));
  }
  ctx.putImageData(image,0,0);
  return mask;
}

function forestView(camera,trees,w,h,pads){
  const cached=forestViews.get(camera);
  if(cached?.trees===trees)return cached;
  const items=[],cells=new Map(),cell=4,cols=Math.ceil(w/cell),rows=Math.ceil(h/cell);
  const detail=clamp((camera.scale-.55)/.45,0,1);
  for(const tree of trees){
    const {x,y,z,height,radius,crownBase}=tree;
    const mid=camera.project({x,y,z:z+(height+crownBase)/2});
    if(mid.x<0||mid.x>=w||mid.y<0||mid.y>=h)continue;
    if(detail<1){
      // Test a real foreground crown in each cell, not a world-space centroid.
      const key=Math.floor(mid.y/cell)*cols+Math.floor(mid.x/cell),old=cells.get(key);
      if(old&&old.depth>=mid.depth)old.count++;
      else cells.set(key,{...mid,count:(old?.count??0)+1});
    }
    if(!detail||!camera.visibleAt(mid.x,mid.y,mid.depth))continue;
    const a=camera.project(tree),b=camera.project({x,y,z:z+height});
    const base=a.y+(b.y-a.y)*crownBase/height;
    items.push({tree,x:a.x,y:mid.y,depth:mid.depth,r:Math.max(1,radius*camera.scale),top:b.y,base,
      foot:camera.visibleAt(a.x,a.y,a.depth)?a.y:base});
  }
  items.sort((a,b)=>a.depth-b.depth);
  const mask=cells.size?canopy(camera,cells,cols,rows,cell,pads):null;
  const forest={trees,items,mask,cell,detail};
  forestViews.set(camera,forest);
  return forest;
}

function ellipse(ctx,x,y,rx,ry,color){
  ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,2*Math.PI);ctx.fillStyle=color;ctx.fill();
}

function drawForest(ctx,camera,{items,mask,cell,detail},pitch){
  const overhead=Math.sin(pitch);
  if(mask){
    ctx.globalAlpha=1-detail;
    ctx.imageSmoothingEnabled=true;
    ctx.drawImage(mask,0,0,mask.width*cell,mask.height*cell);
  }
  ctx.globalAlpha=.84*detail;
  for(const {tree,x,y,r,base,foot,top} of items){
    const [dark,light]=leaves[tree.kind];
    if(foot>base){
      ctx.beginPath();ctx.moveTo(x,foot);ctx.lineTo(x,y);
      ctx.strokeStyle='#594330';ctx.lineWidth=Math.max(1,2*tree.trunkRadius*camera.scale);ctx.stroke();
    }
    const ry=Math.hypot((base-top)/2,r*overhead),shine=.52+tree.shade*.22;
    if(tree.kind==='broadleaf'||base-top<1.5*r){
      ellipse(ctx,x,y,r,ry,dark);
      ellipse(ctx,x-r*.18,y-ry*.2,r*shine,ry*shine,light);
    }else{
      // A conifer's projected crown has a rounded lower rim and a lit flank.
      ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x+r,base);
      ctx.quadraticCurveTo(x,base+r*overhead,x-r,base);ctx.closePath();
      ctx.fillStyle=dark;ctx.fill();
      ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x-r,base);
      ctx.lineTo(x+r*(shine-.5),base);ctx.closePath();ctx.fillStyle=light;ctx.fill();
    }
  }
  ctx.globalAlpha=1;
}

// Enclose the viewport at both elevation extremes. A ground pick at the centre
// alone misses raised layers and fails over DEM gaps or when panned off-centre.
function sampling(grid,camera,w,h,levels,gap){
  let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;
  for(const z of [grid.min+levels[0],grid.max+levels.at(-1)]){
    for(const x of [0,w])for(const y of [0,h]){
      const p=camera.planeAt(x,y,z);
      if(!p)continue;
      left=Math.min(left,p.x);right=Math.max(right,p.x);
      bottom=Math.min(bottom,p.y);top=Math.max(top,p.y);
    }
  }
  if(left===Infinity){left=-grid.halfX;right=grid.halfX;bottom=-grid.halfY;top=grid.halfY;}
  left=Math.max(left,-grid.halfX);right=Math.min(right,grid.halfX);
  bottom=Math.max(bottom,-grid.halfY);top=Math.min(top,grid.halfY);
  if(left>right||bottom>top)return null;
  const center={x:(left+right)/2,y:(bottom+top)/2};
  const radius=Math.hypot(right-left,top-bottom)/2;
  // Limit work for grazing views and large vertical exaggeration.
  const spacing=Math.max(gap/camera.scale,2*radius*Math.sqrt(levels.length/24000));
  return {center,radius,spacing,levels};
}

function field(grid,config){
  const {windX,windY,gust,seed,shear,terrainWind,temperatureC,seaLevelPressurePa}=config;
  const key=JSON.stringify([windX,windY,gust,seed,shear,terrainWind,temperatureC,seaLevelPressurePa]);
  if(winds.get(grid)?.key!==key)winds.set(grid,{key,wind:createWind(grid,config)});
  return winds.get(grid).wind;
}

function arrow(ctx,x,y,dx,dy,color){
  const length=Math.hypot(dx,dy),k=Math.min(.33,6/length),u=dx*k,v=dy*k;
  const tx=x+dx/2,ty=y+dy/2;
  ctx.beginPath();ctx.moveTo(x-dx/2,y-dy/2);ctx.lineTo(tx,ty);
  ctx.moveTo(tx-u-v*.58,ty-v+u*.58);ctx.lineTo(tx,ty);ctx.lineTo(tx-u+v*.58,ty-v-u*.58);
  ctx.strokeStyle='rgba(12,40,52,.83)';ctx.lineWidth=4.4;ctx.stroke();
  ctx.strokeStyle=color;ctx.lineWidth=2;ctx.stroke();
}

function drawWind(ctx,grid,camera,config,w,h,pitch,{levels=[5,15,30],density=1,time=0}){
  const layers=[...new Set(levels.filter(z=>Number.isFinite(z)&&z>0))].sort((a,b)=>a-b);
  if(!layers.length||(!config.windX&&!config.windY))return;
  const gap=64/Math.sqrt(clamp(density,.5,2));
  const query=sampling(grid,camera,w,h,layers,gap*Math.sqrt(Math.max(.32,Math.sin(pitch))));
  if(!query)return;
  const vectors=environmentVectors(grid,field(grid,config),time,query);
  // Keep the best visible sample per layer and cell. Taking turns between
  // layers prevents a regular overhead lattice from hiding a whole altitude.
  const cols=Math.ceil(w/gap),rows=Math.ceil(h/gap);
  const slots=layers.map(()=>new Array(cols*rows));
  for(const p of vectors){
    if(p.speed<.001)continue;
    const a=camera.project(p),{x,y}=a;
    if(x<0||x>=w||y<0||y>=h)continue;
    const u=x/gap,v=y/gap,i=Math.floor(u),j=Math.floor(v),index=j*cols+i;
    const rank=layers.indexOf(p.level);
    const score=(u-i-.5)**2+(v-j-.5)**2+(rank===(i+j)%layers.length?0:.5);
    if(slots[rank][index]?.score<=score||!camera.visibleAt(x,y,a.depth))continue;
    const b=camera.project({x:p.x+p.vx,y:p.y+p.vy,z:p.z+p.vz});
    const dx=b.x-x,dy=b.y-y,span=Math.hypot(dx,dy);
    if(span<.06*camera.scale*p.speed)continue;
    const k=Math.min(.52*gap,14+1.55*p.speed,32)/span;
    slots[rank][index]={x,y,dx:dx*k,dy:dy*k,i,j,score,speed:p.speed};
  }
  const queues=slots.map(layer=>layer.filter(Boolean).sort((a,b)=>b.score-a.score));
  const drawn=new Array(cols*rows);
  function crowded(a){
    if(drawn[a.j*cols+a.i])return true;
    for(let j=Math.max(0,a.j-1);j<=Math.min(rows-1,a.j+1);j++){
      for(let i=Math.max(0,a.i-1);i<=Math.min(cols-1,a.i+1);i++){
        const b=drawn[j*cols+i];
        if(b&&(a.x-b.x)**2+(a.y-b.y)**2<(.6*gap)**2)return true;
      }
    }
    return false;
  }
  while(queues.some(q=>q.length)){
    for(const q of queues){
      let a=q.pop();
      while(a&&crowded(a))a=q.pop();
      if(!a)continue;
      arrow(ctx,a.x,a.y,a.dx,a.dy,a.speed>8?'rgb(255,157,60)':'rgb(89,211,255)');
      drawn[a.j*cols+a.i]=a;
    }
  }
}

/** Transparent sibling of the terrain canvas. All coordinates use CSS pixels.
 * Supply the view and camera from the same render(), and time in seconds. */
export function previewEnvironment(canvas,grid,camera,view,config={},options={}){
  if(canvas.style)canvas.style.pointerEvents='none';
  const w=canvas.clientWidth,h=canvas.clientHeight;
  const ratio=clamp(globalThis.window?.devicePixelRatio??1,1.5,2);
  const width=Math.round(w*ratio),height=Math.round(h*ratio);
  if(canvas.width!==width)canvas.width=width;
  if(canvas.height!==height)canvas.height=height;
  if(!w||!h)return;
  const ctx=canvas.getContext('2d');
  ctx.save();
  try{
    ctx.setTransform(width/w,0,0,height/h,0,0);
    ctx.clearRect(0,0,w,h);
    if(!grid||!camera)return;
    ctx.lineJoin=ctx.lineCap='round';
    const pitch=view.pitch??Math.PI/2;
    if(options.trees){
      const {trees}=vegetation(grid,config);
      drawForest(ctx,camera,forestView(camera,trees,w,h,grid.pads),pitch);
    }
    if(options.arrows)drawWind(ctx,grid,camera,config,w,h,pitch,options);
  }finally{ctx.restore();}
}
