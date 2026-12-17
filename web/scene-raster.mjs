import {strokes} from './scene-strokes.mjs';
import {clamp,point,add,diff,dot} from './scene-camera.mjs';
import {geometry,validCell} from './core/terrain.mjs';

// Native little-endian RGBA (Edge on Windows). Depth is reciprocal camera Z.
const near=.08;
export const rgb=(r,g,b)=>0xff000000|(b<<16)|(g<<8)|r;
export function tint(color,k){
  return rgb(Math.min(255,(color&255)*k),Math.min(255,(color>>>8&255)*k),Math.min(255,(color>>>16&255)*k));
}
function blend(a,b,t){
  const s=1-t;
  return rgb((a&255)*s+(b&255)*t,(a>>>8&255)*s+(b>>>8&255)*t,(a>>>16&255)*s+(b>>>16&255)*t);
}
const haze=rgb(213,230,232);
const palette=[rgb(40,104,84),rgb(75,131,83),rgb(134,158,91),rgb(161,145,99),rgb(147,133,119),rgb(216,217,203)];

// Retain the exact SW–NE mesh, including clipped transition faces. Vertices
// are shared and projected at most once in a frame, after frustum rejection.
export function terrainMesh(g){
  const {nx,ny,halfX,halfY,stepX,stepY}=geometry(g);
  const vertices=[],tiles=[];
  function vertex(p){
    const t=clamp((p.z-(g.min??0))/(g.range||1),0,.99999)*5;
    const base=blend(palette[t|0],palette[(t|0)+1],t%1);
    const color=blend(tint(base,.3+.72*(p.light??1)),rgb(204,184,149),p.soil??0);
    return {x:p.x,y:p.y,z:p.z,color,stamp:0,screen:screenPoint()};
  }
  function at(i){return vertices[i]??=vertex({x:i%nx*stepX-halfX,y:Math.floor(i/nx)*stepY-halfY,z:g.heights[i],light:g.light?.[i]});}
  for(let j=0;j<ny-1;j+=6)for(let i=0;i<nx-1;i+=6){
    const faces=[];
    let lo=Infinity,hi=-Infinity;
    function face(a,b,c){
      lo=Math.min(lo,a.z,b.z,c.z);hi=Math.max(hi,a.z,b.z,c.z);
      faces.push(a,b,c);
    }
    for(let y=j;y<Math.min(ny-1,j+6);y++)for(let x=i;x<Math.min(nx-1,i+6);x++){
      const k=y*nx+x;
      if(!validCell(g,k))continue;
      const patch=g.patches?.get(k);
      if(patch){for(const [a,b,c] of patch)face(vertex(a),vertex(b),vertex(c));}
      else{face(at(k),at(k+1),at(k+nx+1));face(at(k),at(k+nx+1),at(k+nx));}
    }
    if(faces.length)tiles.push({center:point((i+3)*stepX-halfX,(j+3)*stepY-halfY,(lo+hi)/2),
      radius:Math.hypot(stepX*3,stepY*3,(hi-lo)/2),faces});
  }
  return {tiles,stamp:0};
}
// A seamless deterministic tile, sampled in ENU metres. Broad tonal changes
// are mixed with fine gravel once, outside the hot loop.
function groundTexture(){
  let seed=41;
  const data=new Int8Array(256*256);
  for(const size of [32,16,8,4,2,1]){
    const n=256/size,values=new Float32Array(n*n);
    for(let i=0;i<values.length;i++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      values[i]=(seed/4294967296-.5)*(size===1?13:9);
    }
    for(let y=0;y<256;y++)for(let x=0;x<256;x++){
      const i=x/size|0,j=y/size|0,k=(i+1)%n,l=(j+1)%n;
      const u=x/size-i,v=y/size-j;
      const a=values[j*n+i]*(1-u)+values[j*n+k]*u;
      const b=values[l*n+i]*(1-u)+values[l*n+k]*u;
      data[256*y+x]+=Math.round(a*(1-v)+b*v);
    }
  }
  return data;
}
let texture;
function screenPoint(){return {x:0,y:0,z:0,q:0,mask:0,r:0,g:0,b:0};}
export function raster(ctx,w,h){
  const image=ctx.createImageData(w,h),pixels=new Uint32Array(image.data.buffer),depth=new Float32Array(w*h);
  texture??=groundTexture();
  let cam,fx,fy,rx,ry;
  function begin(view){
    cam=view;fx=w*.5/cam.focal;fy=h*.5/cam.focal;rx=Math.hypot(1,fx);ry=Math.hypot(1,fy);
    depth.fill(0);
    for(let y=0;y<h;y++){
      const altitude=cam.forward.z+cam.up.z*(h*.5-y)/cam.focal;
      pixels.fill(blend(haze,rgb(68,147,205),clamp(altitude*1.6,0,1)),y*w,y*w+w);
    }
  }
  function inView(p,r){
    const v=diff(p,cam.eye),z=dot(v,cam.forward);
    return z+r>near && Math.abs(dot(v,cam.right))<=fx*z+rx*r && Math.abs(dot(v,cam.up))<=fy*z+ry*r;
  }
  function project(p,s=screenPoint()){
    const {right:r,forward:f,up:u,eye}=cam;
    const x=p.x-eye.x,y=p.y-eye.y,z=p.z-eye.z;
    s.z=x*f.x+y*f.y+z*f.z;
    s.q=1/Math.max(near,s.z);
    const scale=s.q*cam.focal;
    s.x=w*.5+(x*r.x+y*r.y+z*r.z)*scale;
    s.y=h*.5-(x*u.x+y*u.y+z*u.z)*scale;
    s.mask=(s.z<near?16:0)|(s.x<0?1:s.x>=w?2:0)|(s.y<0?4:s.y>=h?8:0);
    return s;
  }
  function intersect(a,b,A,B){
    const t=(near-A.z)/(B.z-A.z);
    const p=project(add(a,diff(b,a),t));
    p.r=A.r+(B.r-A.r)*t;p.g=A.g+(B.g-A.g)*t;p.b=A.b+(B.b-A.b)*t;
    return p;
  }
  // Two monotone spans per triangle. Pixel centres and a half-open edge rule
  // keep shared edges watertight. Depth stores reciprocal camera distance.
  function fill(a,b,c,color){
    if(a.y>b.y){const t=a;a=b;b=t;}
    if(b.y>c.y){const t=b;b=c;c=t;}
    if(a.y>b.y){const t=a;a=b;b=t;}
    const bottom=Math.min(h,Math.ceil(c.y-.5));
    let y=Math.max(0,Math.ceil(a.y-.5));
    if(y>=bottom)return;
    const slope=(c.x-a.x)/(c.y-a.y),dq=(c.q-a.q)/(c.y-a.y);
    const width=b.x-a.x-(b.y-a.y)*slope;
    if(Math.abs(width)<1e-8)return;
    const dx=(b.q-a.q-(b.y-a.y)*dq)/width;
    // Only terrain has vertex colours. Interpolate colour/Z and 1/Z, then
    // perspective-divide once per short span. Model faces use the fast path.
    const ground=color===null;
    let ar,ag,ab,dr,dg,db,sr,sg,sb;
    if(ground){
      ar=a.r*a.q;ag=a.g*a.q;ab=a.b*a.q;
      sr=(c.r*c.q-ar)/(c.y-a.y);sg=(c.g*c.q-ag)/(c.y-a.y);sb=(c.b*c.q-ab)/(c.y-a.y);
      dr=(b.r*b.q-ar-(b.y-a.y)*sr)/width;
      dg=(b.g*b.q-ag-(b.y-a.y)*sg)/width;
      db=(b.b*b.q-ab-(b.y-a.y)*sb)/width;
    }
    for(let part=0;part<2;part++){
      const l=part?b:a,r=part?c:b,stop=part?bottom:Math.min(bottom,Math.ceil(b.y-.5));
      if(y>=stop)continue;
      const ds=(r.x-l.x)/(r.y-l.y);
      for(;y<stop;y++){
        const x0=a.x+(y+.5-a.y)*slope, x1=l.x+(y+.5-l.y)*ds;
        const left=Math.max(0,Math.ceil(Math.min(x0,x1)-.5)),right=Math.min(w,Math.ceil(Math.max(x0,x1)-.5));
        if(left>=right)continue;
        const v=y+.5-a.y,u=left+.5-x0;
        let q=a.q+v*dq+u*dx;
        if(!ground){
          for(let i=y*w+left,end=y*w+right;i<end;i++,q+=dx){
            if(q>depth[i]){depth[i]=q;pixels[i]=color;}
          }
          continue;
        }
        const xRay=cam.forward.x+cam.up.x*(h*.5-y-.5)/cam.focal;
        const yRay=cam.forward.y+cam.up.y*(h*.5-y-.5)/cam.focal;
        const east=cam.right.x/cam.focal,north=cam.right.y/cam.focal;
        for(let x=left;x<right;){
          const n=Math.min(16,right-x),half=(n-1)*.5,z=1/(q+half*dx);
          const offset=x+.5-x0+half;
          const base=rgb((ar+v*sr+offset*dr)*z+.5,(ag+v*sg+offset*dg)*z+.5,(ab+v*sb+offset*db)*z+.5);
          if(z>155){
            for(let i=y*w+x,end=i+n;i<end;i++,q+=dx){
              if(q>depth[i]){depth[i]=q;pixels[i]=base;}
            }
          }else{
            const start=x+.5-w*.5,z0=1/q,z1=1/Math.max(1e-8,q+n*dx);
            // Fixed-point UV (16 texels/m, 8 fractional bits) fits the full
            // DEM window. Fading suppresses high-frequency shimmer at range.
            let tx=((cam.eye.x+(xRay+east*start)*z0)*4096)|0;
            let ty=((cam.eye.y+(yRay+north*start)*z0)*4096)|0;
            const vx=(((cam.eye.x+(xRay+east*(start+n))*z1)*4096-tx)/n)|0;
            const vy=(((cam.eye.y+(yRay+north*(start+n))*z1)*4096-ty)/n)|0;
            const fade=Math.min(256,(155-z)*2.84)|0;
            for(let i=y*w+x,end=i+n;i<end;i++,q+=dx,tx=(tx+vx)|0,ty=(ty+vy)|0){
              if(q<=depth[i])continue;
              depth[i]=q;
              const grain=texture[(ty&65280)|((tx>>8)&255)];
              pixels[i]=base+0x010101*((grain*fade)>>8);
            }
          }
          x+=n;
        }
      }
    }
  }
  function tri(a,b,c,color,A=project(a),B=project(b),C=project(c)){
    if(A.z<near&&B.z<near&&C.z<near)return;
    if(Math.min(A.z,B.z,C.z)>=near){if(!(A.mask&B.mask&C.mask))fill(A,B,C,color);return;}
    const poly=[];
    if(A.z>=near)poly.push(A);
    if((A.z<near)!==(B.z<near))poly.push(intersect(a,b,A,B));
    if(B.z>=near)poly.push(B);
    if((B.z<near)!==(C.z<near))poly.push(intersect(b,c,B,C));
    if(C.z>=near)poly.push(C);
    if((C.z<near)!==(A.z<near))poly.push(intersect(c,a,C,A));
    for(let i=2;i<poly.length;i++)fill(poly[0],poly[i-1],poly[i],color);
  }
  function shade(p,stamp){
    const s=project(p,p.screen);
    const fog=clamp((s.z-40)/1450,0,.91),color=blend(p.color,haze,fog);
    s.r=color&255;s.g=color>>>8&255;s.b=color>>>16&255;
    p.stamp=stamp;
  }
  // Cache only the fixed A–B view. Reuse requires an exact pose match,
  // so subpixel drags and zoom changes always invalidate the saved frame.
  let saved;
  function terrain(mesh){
    const key=cam.mode==='route'?[cam.eye,cam.forward,cam.right,cam.focal].map(p=>
      typeof p==='number'?p:[p.x,p.y,p.z].join(',')).join('/') : null;
    if(key && saved?.mesh===mesh && saved.key===key){
      pixels.set(saved.pixels);depth.set(saved.depth);return;
    }
    const stamp=++mesh.stamp;
    for(const tile of mesh.tiles){
      if(!inView(tile.center,tile.radius))continue;
      const list=tile.faces;
      for(let i=0;i<list.length;i+=3){
        const a=list[i],b=list[i+1],c=list[i+2];
        if(a.stamp!==stamp)shade(a,stamp);
        if(b.stamp!==stamp)shade(b,stamp);
        if(c.stamp!==stamp)shade(c,stamp);
        const A=a.screen,B=b.screen,C=c.screen;
        if((A.mask&B.mask&C.mask&16)||(!(16&(A.mask|B.mask|C.mask))&&(A.mask&B.mask&C.mask)))continue;
        tri(a,b,c,null,A,B,C);
      }
    }
    if(key){
      saved??={pixels:new Uint32Array(w*h),depth:new Float32Array(w*h)};
      saved.mesh=mesh;saved.key=key;saved.pixels.set(pixels);saved.depth.set(depth);
    }
  }
  const {line,stroke,arrow}=strokes(w,h,pixels,depth,project,intersect,near,blend);
  function visible(s,epsilon=.001){return !s.mask&&s.q*(1+epsilon)>=depth[(s.y|0)*w+(s.x|0)];}
  return {w,h,begin,terrain,project,inView,tri,line,arrow,stroke,clip:intersect,near,visible,present:()=>ctx.putImageData(image,0,0),pixels,depth};
}
