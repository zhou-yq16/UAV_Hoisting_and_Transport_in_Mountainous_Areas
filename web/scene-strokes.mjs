import {clamp} from './scene-camera.mjs';

// Signed distance to the core edge in pixels. Composite the narrow contrast
// rim and core together, so a steep outline never depth-tests against itself.
const rimWidth=.46;
export function strokes(w,h,pixels,depth,project,intersect,near,blend){
  const slot=new Uint32Array(w*h),indices=[],coverage=[],closest=[];
  let count=0;
  function paint(i,q,amount,color,rim){
    if(amount>=1)pixels[i]=color;
    else if(rim===null)pixels[i]=blend(pixels[i],color,amount);
    else{
      const total=Math.min(1,amount+rimWidth),inside=Math.max(0,amount);
      pixels[i]=blend(pixels[i],blend(rim,color,inside/total),total);
    }
    depth[i]=q;
  }
  // Union round joins before compositing. Even a hundred subpixel segments
  // sharing a pixel must not darken it a hundred times. Clear only hits.
  function hit(i,q,amount){
    let j=slot[i]-1;
    if(j<0){
      j=count++;slot[i]=j+1;indices[j]=i;coverage[j]=amount;closest[j]=q;
    }else{
      coverage[j]=Math.max(coverage[j],amount);closest[j]=Math.max(closest[j],q);
    }
  }
  function flush(color,rim){
    for(let j=0;j<count;j++){
      const i=indices[j];slot[i]=0;paint(i,closest[j],coverage[j],color,rim);
    }
    count=0;
  }
  function segment(A,B,color,width,bias,rim,join,endWidth=width){
    const vertical=Math.abs(B.y-A.y)>Math.abs(B.x-A.x);
    const x=vertical?A.y:A.x,y=vertical?A.x:A.y;
    const dx=(vertical?B.y:B.x)-x,dy=(vertical?B.x:B.y)-y;
    const inv=1/(dx*dx+dy*dy||1),slope=dx?dy/dx:0;
    const border=rim===null?0:rimWidth,outer=.5*Math.max(width,endWidth)+.5+border;
    const lo=Math.max(0,Math.floor(Math.min(x,x+dx)-outer));
    const hi=Math.min(vertical?h:w,Math.ceil(Math.max(x,x+dx)+outer));
    const q0=(dx?A.q:Math.max(A.q,B.q))*(1+bias),dq=(B.q-A.q)*(1+bias);
    for(let u=lo;u<hi;u++){
      const du=u+.5-x,mid=y+du*slope;
      const start=Math.max(0,Math.floor(mid-1.42*outer));
      const end=Math.min(vertical?w:h,Math.ceil(mid+1.42*outer));
      for(let v=start;v<end;v++){
        const dv=v+.5-y,t=clamp((du*dx+dv*dy)*inv,0,1);
        const ex=du-t*dx,ey=dv-t*dy,d2=ex*ex+ey*ey;
        if(d2>=outer*outer)continue;
        const i=vertical?u*w+v:v*w+u,q=q0+dq*t;
        if(q<depth[i])continue;
        const amount=.5+.5*(width+t*(endWidth-width))-Math.sqrt(d2);
        if(amount<=-border)continue;
        if(join)hit(i,q,amount);else paint(i,q,amount,color,rim);
      }
    }
  }
  function line(a,b,color,width=1,bias=0,rim=null){
    let A=project(a),B=project(b);
    if(A.z<near&&B.z<near)return;
    if(A.z<near)A=intersect(a,b,A,B);else if(B.z<near)B=intersect(b,a,B,A);
    segment(A,B,color,width,bias,rim,false);
  }
  // Paths are already clipped and projected. A null separates visible runs.
  function stroke(path,color,width,rim=null){
    for(let i=1;i<path.length;i++){
      const a=path[i-1],b=path[i];
      if(a&&b)segment(a,b,color,a.width??width,0,rim,true,b.width??width);
    }
    flush(color,rim);
  }
  function arrow(a,b,color,width=1.7){
    let A=project(a),B=project(b);
    if(!(width>0)||!Number.isFinite(width)||(A.z<near&&B.z<near))return;
    const rim=0xff4b3219|0;
    if(B.z<near){segment(A,intersect(b,a,B,A),color,width,0,rim,false);return;}
    if(A.z<near)A=intersect(a,b,A,B);
    const length=Math.hypot(B.x-A.x,B.y-A.y);
    if(!(length>.01))return;
    const ux=(B.x-A.x)/length,uy=(B.y-A.y)/length;
    const size=Math.min(.65*length,Math.max(6,4*width,Math.min(14,.29*length)));
    const half=Math.min(.64*size,Math.max(1.7*width,.43*size));
    const x=B.x-size*ux,y=B.y-size*uy,dq=(B.q-A.q)/length;
    // Stop the shaft at the base. Its round cap nests inside the head.
    segment(A,{x,y,q:B.q-size*dq},color,Math.min(width,size*.58),0,rim,true);
    const extent=Math.max(size,half)+1,scale=1/Math.hypot(size,half);
    const x0=Math.max(0,Math.floor(x-extent)),x1=Math.min(w,Math.ceil(x+extent));
    const y0=Math.max(0,Math.floor(y-extent)),y1=Math.min(h,Math.ceil(y+extent));
    for(let j=y0;j<y1;j++)for(let i=x0;i<x1;i++){
      const dx=i+.5-x,dy=j+.5-y,along=ux*dx+uy*dy,across=Math.abs(uy*dx-ux*dy);
      const amount=.5+Math.min(along,size-along,((size-along)*half-across*size)*scale);
      if(amount<=-rimWidth)continue;
      const q=B.q-clamp(size-along,0,size)*dq,k=j*w+i;
      if(q>=depth[k])hit(k,q,amount);
    }
    flush(color,rim);
  }
  return {line,stroke,arrow};
}
