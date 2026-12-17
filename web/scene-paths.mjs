import {add,axes,clamp,diff,dot,norm,unit} from './scene-camera.mjs';
import {geometry,surface,validCell} from './core/terrain.mjs';
import {boxContact,terrainQuery} from './core/cable-geometry.mjs';

// Only visit trees in the cells touched by a candidate chord or control hull.
// A forest belongs to a single immutable grid and can be dropped on a reseed.
const bins=new WeakMap(), terrainQueries=new WeakMap();
function treeCells(grid,trees){
  if(bins.has(trees))return bins.get(trees);
  const {nx,ny,stepX,stepY,halfX,halfY}=geometry(grid),cells=[];
  for(const p of trees){
    const r=p.radius*1.25;
    const right=Math.min(nx-2,Math.floor((p.x+r+halfX)/stepX));
    const top=Math.min(ny-2,Math.floor((p.y+r+halfY)/stepY));
    for(let j=Math.max(0,Math.floor((p.y-r+halfY)/stepY));j<=top;j++){
      for(let i=Math.max(0,Math.floor((p.x-r+halfX)/stepX));i<=right;i++)(cells[j*nx+i]??=[]).push(p);
    }
  }
  bins.set(trees,cells);
  return cells;
}

// A conservative upper bound for every triangle in the footprint, including
// pad transitions. Unknown cells never authorize a new chord or curve.
export function clearance(grid,frame,config,trees){
  const cells=trees?.length?treeCells(grid,trees):null;
  const {nx,ny,stepX,stepY,halfX,halfY}=geometry(grid);
  const {heights}=grid,beam=config.kind==='beam';
  const cargo=frame.cargo,basis=axes(frame.cargoQ),extents=beam?[2.02,.22,.25]:[.52,.52,.55];
  function clear(points,rope=false){
    let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity,z=Infinity,topZ=-Infinity;
    for(const p of points){
      x0=Math.min(x0,p.x);x1=Math.max(x1,p.x);y0=Math.min(y0,p.y);y1=Math.max(y1,p.y);z=Math.min(z,p.z);topZ=Math.max(topZ,p.z);
    }
    if(x0< -halfX||x1>halfX||y0< -halfY||y1>halfY)return false;
    const left=Math.floor((x0+halfX)/stepX),right=Math.min(nx-2,Math.floor((x1+halfX)/stepX));
    const bottom=Math.floor((y0+halfY)/stepY),top=Math.min(ny-2,Math.floor((y1+halfY)/stepY));
    for(let j=Math.min(bottom,ny-2);j<=top;j++)for(let i=Math.min(left,nx-2);i<=right;i++){
      const k=j*nx+i;
      if(!validCell(grid,k))return false;
      if(cells?.[k])for(const p of cells[k]){
        if(p.z<=topZ&&p.z+p.height>=z&&Math.hypot(p.x-clamp(p.x,x0,x1),p.y-clamp(p.y,y0,y1))<=p.radius*1.25)return false;
      }
      const faces=grid.patches?.get(k);
      if(faces){
        for(const face of faces)for(const p of face)if(p.z+.015>=z)return false;
      }else if(Math.max(heights[k],heights[k+1],heights[k+nx],heights[k+nx+1])+.015>=z)return false;
    }
    // A conservative sphere encloses the swept rotor disks. Apply only to
    // rope hulls, since the current drone is the endpoint of its own trail.
    const d=frame.drone;
    if(rope&&d&&Math.hypot(d.x-clamp(d.x,x0,x1),d.y-clamp(d.y,y0,y1),
      d.z-clamp(d.z,z,topZ))<1.92)return false;
    if(!cargo)return true;
    // One separating face suffices for the entire convex hull in cargo axes.
    for(let i=0;i<3;i++){
      let lo=Infinity,hi=-Infinity;
      for(const p of points){
        const d=dot(diff(p,cargo),basis[i]);lo=Math.min(lo,d);hi=Math.max(hi,d);
      }
      if(lo>extents[i]||hi< -extents[i])return true;
    }
    return false;
  };
  // Contacting spans still get rounded. Check short candidate chords against
  // the actual contact surface and only reject new intersections.
  clear.conform = p => {
    const ground=surface(grid,p.x,p.y), minimum=ground?.z+(config.diameter??.008)/2;
    return Number.isFinite(minimum)&&p.z<minimum?{...p,z:minimum}:p;
  };
  clear.allowCurve = (samples,a,b) => {
    if (!terrainQueries.has(grid)) terrainQueries.set(grid,terrainQuery(grid));
    const ground=terrainQueries.get(grid);
    const half=beam?{x:2-1e-5,y:.2-1e-5,z:.2-1e-5}:{x:.5-1e-5,y:.5-1e-5,z:.5-1e-5};
    const local=p=>{
      const d=diff(p,cargo);
      return {x:dot(d,basis[0]),y:dot(d,basis[1]),z:dot(d,basis[2])};
    };
    if(cargo&&boxContact(local(a),local(b),half,0))return false;
    try {
      for(let i=1;i<samples.length;i++) {
        const p=samples[i-1], q=samples[i], hit=ground(p,q,.0005);
        if(hit&&hit.distance<-.0005)return false;
        if(cargo&&boxContact(local(p),local(q),half,0))return false;
      }
    } catch {return false;}
    return true;
  };
  return clear;
}

const mid=(a,b)=>add(a,diff(b,a),.5);
function distance2(p,a,b){
  const x=b.x-a.x,y=b.y-a.y;
  const t=clamp(((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1),0,1);
  return (a.x+t*x-p.x)**2+(a.y+t*y-p.y)**2;
}
// Centripetal Catmull–Rom, converted to cubic Bézier handles. The curve
// passes through every physical knot and is sampled to subpixel precision.
export function ropePath(nodes,r,clear,linear=false){
  if(linear||nodes.length<3)return nodes;
  const path=[nodes[0]];
  function handle(i,j){
    const a=nodes[i], b=nodes[j], previous=nodes[2*i-j], v=diff(b,a);
    if(!previous)return add(a,v,1/3);
    const u=diff(a,previous), h=Math.sqrt(norm(u)), k=Math.sqrt(norm(v));
    if(h<1e-6||k<1e-6)return a;
    const tangent=add(add({x:0,y:0,z:0},u,k*k/(3*h*(h+k))),v,h/(3*(h+k)));
    const limit=Math.min(norm(u),norm(v))*.47, size=norm(tangent);
    return add(a,tangent,size>limit?limit/size:1);
  }
  function divide(points,a,u,v,b,A,B,level,minLevel){
    const U=r.project(u),V=r.project(v);
    if(level===6||(level>=minLevel&&Math.max(distance2(U,A,B),distance2(V,A,B))<=.13**2)){
      points.push(b);return;
    }
    const x=mid(a,u),y=mid(u,v),z=mid(v,b),l=mid(x,y),h=mid(y,z),m=mid(l,h),M=r.project(m);
    divide(points,a,x,l,m,A,M,level+1,minLevel);
    divide(points,m,h,z,b,M,B,level+1,minLevel);
  }
  for(let i=1;i<nodes.length;i++){
    const a=nodes[i-1],b=nodes[i],u=handle(i-1,i),v=handle(i,i-1),hull=[a,u,v,b];
    if(hull.some(p=>r.project(p).z<r.near)){path.push(b);continue;}
    const safe=!clear||clear(hull,true), samples=[a];
    if(!safe&&!clear.allowCurve){path.push(b);continue;}
    divide(samples,a,u,v,b,r.project(a),r.project(b),0,safe?0:2);
    if(!safe){
      for(let j=1;j<samples.length-1;j++)samples[j]=clear.conform(samples[j]);
      if(!clear.allowCurve(samples,a,b)){path.push(b);continue;}
    }
    path.push(...samples.slice(1));
  }
  return path;
}

// Process in fixed blocks anchored at the start of the recording. A growing
// tail cannot change the choice of samples in older blocks at a fixed pose.
const block=256;
export function projectedPath(r,points,focal,clear){
  const out=[],screen=[],stack=[];
  // Reuse rejected projections between blocks, but keep the accepted ones
  // alive until the whole stroke has been composited.
  function emit(i){
    const p=screen[i];
    out.push(clear?{x:p.x,y:p.y,q:p.q}:p);
  }
  function simplify(start,end,offset){
    emit(start);
    if(!clear){for(let i=start+1;i<=end;i++)out.push(screen[i]);return;}
    if(start===end)return;
    stack.push(start,end);
    while(stack.length){
      const last=stack.pop(),first=stack.pop(),a=screen[first],b=screen[last];
      if(last===first+1){emit(last);continue;}
      const dx=b.x-a.x,dy=b.y-a.y,inv=1/(dx*dx+dy*dy||1);
      let split=-1,worst=.32**2;
      for(let i=first+1;i<last;i++){
        const p=screen[i],source=points[offset+i];
        if(source.contact||source.keep){split=i;break;}
        const t=clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)*inv,0,1);
        const error=(p.x-a.x-dx*t)**2+(p.y-a.y-dy*t)**2;
        // A projected straight line can still go behind a ridge and back.
        const depthError=Math.abs(p.q-a.q-(b.q-a.q)*t)/p.q;
        const score=Math.max(error,(depthError*focal)**2);
        if(score>worst){worst=score;split=i;}
      }
      if(split<0&&!clear([points[offset+first],points[offset+last]]))split=(first+last)>>1;
      if(split<0)emit(last);
      else stack.push(split,last,first,split);
    }
  }
  for(let base=0;base<points.length-1;base+=block){
    const last=Math.min(block,points.length-base-1);
    let outside=31;
    for(let i=0;i<=last;i++){
      const p=points[base+i],s=p?r.project(p,clear?(screen[i]??undefined):undefined):null;
      screen[i]=s;
      if(s&&outside)outside&=s.z<r.near?16:
        (s.x< -4?1:s.x>r.w+4?2:0)|(s.y< -4?4:s.y>r.h+4?8:0);
    }
    if(outside)continue;
    let start=-1;
    for(let i=0;i<=last;i++){
      const p=points[base+i],s=screen[i];
      if(s&&s.z>=r.near){
        if(start<0){
          start=i;
          if(i&&screen[i-1])out.push(r.clip(points[base+i-1],p,screen[i-1],s));
        }
      }else if(start>=0){
        simplify(start,i-1,base);
        if(s)out.push(r.clip(p,points[base+i-1],s,screen[i-1]));
        out.push(null);start=-1;
      }
    }
    if(start>=0)simplify(start,last,base);
    out.push(null);
  }
  return out;
}
