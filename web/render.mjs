import {geometry,surface,validCell} from './core/terrain.mjs';
// Orthographic CPU rasterizer. Depth and world coordinates share the same affine transform.
// Repaint only on camera or layer changes, with a smaller buffer while dragging.
const palette = [[30,84,79],[52,116,98],[104,151,104],[167,179,112],[205,185,126],[186,148,106],[173,140,116],[217,202,177],[250,247,234]];
export const ramp = `linear-gradient(90deg,${palette.map(c=>`rgb(${c})`).join(',')})`;
const clamp = (x,l,h) => Math.min(h,Math.max(l,x));
const rgb = Array.from({length:1025},(_,i)=> {
  const t=i/1024*(palette.length-1), j=Math.min(Math.floor(t),palette.length-2);
  return palette[j].map((v,k)=>v+(t-j)*(palette[j+1][k]-v));
});

export function prepare(g) {
  Object.assign(g,geometry(g));
  const {heights:z,mask,nx:n,ny,stepX,stepY}=g;
  const good=z.filter((v,i)=>mask[i] && Number.isFinite(v));
  if (!good.length) throw Error('该窗口没有有效高程');
  g.min=good.reduce((a,b)=>Math.min(a,b)); g.max=good.reduce((a,b)=>Math.max(a,b));
  g.range=g.max-g.min;
  g.interval=g.range>800?100:g.range>300?50:20;
  const valid=i=>mask[i] && Number.isFinite(z[i]);
  g.light=Array.from(z,(v,i)=>{
    const east=(i%n<n-1 && valid(i+1)?z[i+1]:v)-(i%n && valid(i-1)?z[i-1]:v);
    const north=((i<n*(ny-1) && valid(i+n)?z[i+n]:v)-(i>=n && valid(i-n)?z[i-n]:v))*stepX/stepY;
    const k=2*stepX, f=clamp(1000/(g.range||1),1,5);
    const dot=(.71*east*f-.39*north*f+.58*k)/Math.hypot(east*f,north*f,k);
    return .65+.59*dot;
  });
  return g;
}

export function render(canvas,g,view,fast=false) {
  const ratio=fast ? .65 : Math.min(1.8,(globalThis.window?.devicePixelRatio??1)*1.25);
  const width=canvas.clientWidth,height=canvas.clientHeight;
  const w=canvas.width=Math.round(canvas.clientWidth*ratio), h=canvas.height=Math.round(canvas.clientHeight*ratio);
  if(!w||!h) return;
  const {nx:n,ny,stepX,stepY,halfX,halfY,heights:z,min,range,mask,interval}=g;
  const ctx=canvas.getContext('2d'), image=ctx.createImageData(w,h), pixels=image.data;
  const depth=new Float64Array(w*h).fill(-Infinity);
  const rx=w/width,ry=h/height;
  const {yaw=0,pitch=Math.PI/2}=view;
  const ca=Math.cos(yaw),sa=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const ex=view.exag??1, floor=min-100/ex;
  const basis=(x,y,height)=>{
    const q=-sa*x+ca*y, k=(height-min)*ex;
    return [ca*x+sa*y,-sp*q-cp*k,-cp*q+sp*k];
  };
  const vertices=Array.from(z,(v,i)=>basis((i%n-(n-1)/2)*stepX,(Math.floor(i/n)-(ny-1)/2)*stepY,v));
  const maxX=halfX*Math.abs(ca)+halfY*Math.abs(sa);
  const topY=vertices.reduce((v,p,i)=>mask[i]&&Number.isFinite(p[1])?Math.min(p[1],v):v,Infinity);
  const bottomY=sp*(halfX*Math.abs(sa)+halfY*Math.abs(ca))+100*cp;
  const mpp=view.metersPerPixel, focus=view.focus;
  if(mpp!=null && !(Number.isFinite(mpp)&&mpp>0))throw RangeError('每像素米数无效');
  const scale=mpp==null ? Math.min(width*.84/(2*maxX),height*.86/(bottomY-topY))*(view.zoom??1) : 1/mpp;
  const center=focus?basis(focus.x,focus.y,focus.z):[0,(topY+bottomY)/2];
  const ox=width/2+(view.panX??0)-center[0]*scale;
  const oy=height*(focus ? .5 : .52)+(view.panY??0)-center[1]*scale;
  const screen=(p,elev,light,soil=0)=>[(ox+p[0]*scale)*rx,(oy+p[1]*scale)*ry,p[2],elev,light,soil];
  const pts=vertices.map((p,i)=>screen(p,z[i],g.light[i]));
  function world(x,y,d){
    const east=(x/rx-ox)/scale,q=-(y/ry-oy)/scale*sp-d*cp;
    return [ca*east-sa*q,sa*east+ca*q];
  }

  // Bucket the very same projected triangles for subpixel visibility and picks.
  // A rounded depth-buffer sample could land on a different face or in a hole.
  const tile=32, cols=Math.ceil(w/tile), bins=Array.from({length:cols*Math.ceil(h/tile)},()=>[]);
  function hit(x,y){
    if(!(x>=0&&x<w&&y>=0&&y<h))return null;
    const bin=bins[Math.floor(y/tile)*cols+Math.floor(x/tile)];
    let best=-Infinity,side=false;
    for(let k=0;k<bin.length;k+=4){
      const A=bin[k],B=bin[k+1],C=bin[k+2];
      const ux=B[0]-A[0],uy=B[1]-A[1],vx=C[0]-A[0],vy=C[1]-A[1];
      const det=ux*vy-uy*vx;
      const u=((x-A[0])*vy-(y-A[1])*vx)/det,v=((y-A[1])*ux-(x-A[0])*uy)/det;
      if(u< -1e-9||v< -1e-9||u+v>1+1e-9)continue;
      const d=A[2]+(B[2]-A[2])*u+(C[2]-A[2])*v;
      if(d>=best){best=d;side=bin[k+3];}
    }
    return {depth:best,side};
  }
  const earth=[232,211,170], green=[16,151,88], orange=[241,119,29];
  function face(A,B,C,wall=0) {
    const ux=B[0]-A[0],uy=B[1]-A[1],vx=C[0]-A[0],vy=C[1]-A[1];
    const det=ux*vy-uy*vx;
    if(Math.abs(det)<1e-12)return;
    const left=Math.min(A[0],B[0],C[0]),right=Math.max(A[0],B[0],C[0]);
    const bottom=Math.min(A[1],B[1],C[1]),upper=Math.max(A[1],B[1],C[1]);
    if(right<0||left>=w||upper<0||bottom>=h)return;
    const l=Math.max(0,Math.floor(left)),r=Math.min(w-1,Math.floor(right));
    const low=Math.max(0,Math.floor(bottom)),high=Math.min(h-1,Math.floor(upper));
    for(let j=Math.floor(low/tile);j<=Math.floor(high/tile);j++)
      for(let i=Math.floor(l/tile);i<=Math.floor(r/tile);i++)bins[j*cols+i].push(A,B,C,wall);
    const za=wall?0:A[3],zb=wall?0:B[3]-za,zc=wall?0:C[3]-za;
    const line=Math.min(interval*.045, .58*Math.hypot(zb*vy-zc*uy,zc*ux-zb*vx)/Math.abs(det));
    for(let y=low;y<=high;y++)for(let x=l;x<=r;x++) {
      const u=((x-A[0])*vy-(y-A[1])*vx)/det, v=((y-A[1])*ux-(x-A[0])*uy)/det;
      if(u< -1e-8||v< -1e-8||u+v>1.00000001)continue;
      const d=A[2]+(B[2]-A[2])*u+(C[2]-A[2])*v, i=y*w+x;
      if(d<depth[i])continue;
      depth[i]=d;
      const elev=za+zb*u+zc*v;
      let bright=wall||A[4]*(1-u-v)+B[4]*u+C[4]*v;
      let color=wall?[95,113,105]:rgb[range?clamp(Math.round(1024*(elev-min)/range),0,1024):320];
      if(!wall && view.contours && Math.abs(elev-Math.round(elev/interval)*interval)<line)bright*=.73;
      if(wall){
        const altitude=(-(y/ry-oy)/scale*cp+sp*d);
        bright*=.88+.10*Math.cos(altitude*.018)+.04*Math.sin(altitude*.104);
      }
      let soil=wall?0:A[5]*(1-u-v)+B[5]*u+C[5]*v;
      if(soil>0){
        const [wx,wy]=world(x,y,d);
        for(const pad of g.pads){
          const edge=Math.max(Math.abs(wx-pad.x),Math.abs(wy-pad.y))-pad.size/2;
          if(Math.abs(edge)*scale<=Math.min(1.4,scale*pad.size*.15)){
            color=pad.id==='A'?green:orange;bright=1;soil=0;break;
          }
        }
      }
      const k=i*4;
      for(let ch=0;ch<3;ch++)pixels[k+ch]=(color[ch]*(1-soil)+earth[ch]*soil)*bright;
      pixels[k+3]=255;
    }
  }
  if(cp>1e-5){
    function side(a,b,factor){
      if(!mask[a]||!mask[b]||!Number.isFinite(z[a])||!Number.isFinite(z[b]))return;
      const k=pts.length;
      for(const i of [a,b])pts.push(screen(basis(i%n*stepX-halfX,Math.floor(i/n)*stepY-halfY,floor)));
      face(pts[a],pts[b],pts[k+1],factor); face(pts[a],pts[k+1],pts[k],factor);
    }
    const row=ca>=0?0:n*(ny-1), col=sa>=0?n-1:0;
    for(let i=0;i<n-1;i++)side(row+i,row+i+1,1.17);
    for(let i=0;i<ny-1;i++)side(i*n+col,i*n+col+n,.85);
  }
  for(let i=0;i<n*(ny-1);i++) {
    if(i%n===n-1||!validCell(g,i))continue;
    const faces=g.patches?.get(i);
    if(faces){
      const project=p=>screen(basis(p.x,p.y,p.z),p.z,p.light,p.soil);
      for(const [a,b,c] of faces)face(project(a),project(b),project(c));
    }else{
      face(pts[i],pts[i+1],pts[i+n+1]);face(pts[i],pts[i+n+1],pts[i+n]);
    }
  }
  ctx.putImageData(image,0,0);
  // Overlay coordinates are CSS pixels, independent of the drag buffer resolution.
  function project(p){
    const [u,v,depth]=basis(p.x,p.y,p.z);
    return {x:ox+u*scale,y:oy+v*scale,depth};
  }
  function visibleAt(x,y,d){
    const h=hit(x*rx,y*ry);
    return !!h&&d>=h.depth-1e-7;
  }
  return {
    scale,project,visibleAt,
    // Nearest raster sample for low-resolution overlay masks only. Vertical
    // side faces map to the grid perimeter. Picking still uses exact triangles.
    rasterGround(x,y){
      const px=Math.round(x*rx),py=Math.round(y*ry);
      if(px<0||py<0||px>=w||py>=h)return null;
      const d=depth[py*w+px];
      if(!Number.isFinite(d))return null;
      const p=world(px,py,d);
      return Math.abs(p[0])<halfX-1e-7&&Math.abs(p[1])<halfY-1e-7?p:null;
    },
    // Intersect a screen ray with a constant elevation plane (not a terrain pick).
    planeAt(x,y,z){
      if(Math.abs(sp)<1e-8)return null;
      const u=(x-ox)/scale,q=((oy-y)/scale-cp*(z-min)*ex)/sp;
      return {x:ca*u-sa*q,y:sa*u+ca*q};
    },
    pick(x,y){
      const px=x*rx,py=y*ry,h=hit(px,py);
      if(!h||h.side||!Number.isFinite(h.depth))return null;
      const [wx,wy]=world(px,py,h.depth);
      const east=clamp(wx,-halfX,halfX),north=clamp(wy,-halfY,halfY);
      return surface(g,east,north)?[east,north]:null;
    },
    locate(p){
      const {x,y,depth}=project(p);
      return {x,y,visible:visibleAt(x,y,depth)};
    }
  };
}
