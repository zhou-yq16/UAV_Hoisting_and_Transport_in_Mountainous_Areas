import {projectedPath,ropePath} from './scene-paths.mjs';
import {axes,transform,point,diff,add,clamp,unit,cross,dot} from './scene-camera.mjs';
import {rgb,tint} from './scene-raster.mjs';

const dark=rgb(23,36,49),steel=rgb(71,95,111),white=rgb(233,244,249),amber=rgb(255,182,45),
  orange=rgb(255,93,26),mint=rgb(55,251,196),sun=unit(point(-.55,-.4,1)),tau=Math.PI*2;

// Model coordinates are in metres. All faces, including straps and slings,
// compete with terrain in the same depth buffer.
export function vehicles(r,cam,f,config,options={},clear){
  function quad(a,b,c,d,color){
    const n=unit(cross(diff(b,a),diff(c,a)));
    if(dot(n,diff(cam.eye,a))<=0)return;
    color=tint(color,.73+.36*dot(n,sun));
    r.tri(a,b,c,color);r.tri(a,c,d,color);
  }
  function prism(outline,low,high,color){
    const top=outline.map(([x,y])=>at(x,y,high)),bottom=outline.map(([x,y])=>at(x,y,low));
    for(let i=0;i<top.length;i++){
      const j=(i+1)%top.length;
      quad(bottom[i],bottom[j],top[j],top[i],color);
      if(i>0&&j){r.tri(top[0],top[i],top[j],color);r.tri(bottom[0],bottom[i],bottom[j],tint(color,.54));}
    }
  }
  function box(x,y,z,a,b,c,color){prism([[x-a,y-b],[x+a,y-b],[x+a,y+b],[x-a,y+b]],z-c,z+c,color);}
  function cylinder(x,y,z,radius,h,color){
    prism(Array.from({length:10},(_,i)=>[x+radius*Math.cos(i*tau/10),y+radius*Math.sin(i*tau/10)]),z,z+h,color);
  }
  function cable(a,b,color,width){r.line(a,b,color,width,0,dark);}
  const {drone,cargo,yaw=0,hook,nodes,time=0}=f;
  const body=transform(drone,axes(f.droneQ,yaw));
  const [sx,sy]=config.aircraft?.footprint??[2,2];
  let at=(x,y,z)=>body(x*sx/2,y*sy/2,z);
  const scale=cam.focal*r.project(drone).q;
  if(cam.mode!=='fpv'&&r.inView(drone,2)){
    const nose=at(0,1.51,.44);
    if(scale<8){
      cable(drone,body(0,9/scale,0),orange,4);
      for(const s of [-1,1])cable(body(-5/scale,s*5/scale,0),body(5/scale,-s*5/scale,0),white,2);
    }else{
      box(0,0,.06,.33,.52,.14,dark);
      if(config.groundStart)for(const side of [-1,1]){
        box(side*.37,0,-.137,.046,.55,.013,steel);
        for(const y of [-.31,.31])box(side*.31,y,-.095,.058,.032,.05,dark);
      }
      if(f.attached&&nodes?.length&&Math.abs(config.offset??0)>.3){
        cable(at(0,0,0),nodes[0],steel,Math.max(2,.05*scale));
      }
      prism([[-.35,-.4],[-.21,-.57],[.21,-.57],[.35,-.4],[.35,.35],[.19,.61],[-.19,.61],[-.35,.35]],.14,.33,white);
      box(0,0,.33,.16,.34,.026,steel);
      for(let i=-2;i<=2;i++)box(0,i*.093,.363,.115,.019,.009,dark);
      box(0,.58,.115,.115,.064,.068,dark);
      box(0,.65,.12,.05,.011,.033,rgb(89,179,201));
      box(0,.51,.23,.22,.07,.12,orange);
      box(0,-.52,.17,.19,.04,.055,mint);
      for(const x of [-1,1]){
        box(x*.46,0,-.3,.028,.52,.029,steel);
        box(x*.285,-.07,.317,.066,.3,.066,dark);
        box(x*.285,.205,.375,.06,.02,.014,orange);
        for(const y of [-1,1]){
          const a=x*.84,b=y*.8;
          cable(at(x*.26,y*.29,-.03),at(x*.46,y*.35,-.29),steel,Math.max(1,.038*scale));
          cable(at(x*.25,y*.25,.14),at(a,b,.14),steel,Math.max(1,.087*scale));
          cylinder(a,b,.025,.113,.23,dark);
          cylinder(a,b,.215,.12,.034,y>0?orange:mint);
          cylinder(a,b,.25,.07,.076,white);
          const angle=x*y*time*17.4+x*.6;
          for(const s of [-1,1]){
            const blade=(v,k)=>at(a+s*(v*Math.cos(angle)-k*Math.sin(angle)),b+s*(v*Math.sin(angle)+k*Math.cos(angle)),.31);
            quad(blade(.04,-.04),blade(.68,-.021),blade(.68,.021),blade(.04,.04),dark);
            quad(blade(.58,-.025),blade(.676,-.022),blade(.676,.022),blade(.58,.025),white);
          }
          for(let i=0;i<32;i++){
            const edge=t=>at(a+.68*Math.cos(t),b+.68*Math.sin(t),.316);
            r.line(edge(i*tau/32),edge((i+1)*tau/32),i%16<4?white:steel);
          }
        }
        cable(at(x*.18,1.15,.42),nose,orange,2);
      }
      cable(at(0,.75,.42),nose,orange,2);
    }
  }
  if(cargo&&r.inView(cargo,2.2)){
    at=transform(cargo,axes(f.cargoQ));
    const beam=config.kind==='beam',a=beam?2:.5,b=beam?.2:.5;
    box(0,0,0,a,b,b,amber);
    for(const z of [-1,1])box(0,0,z*b*.9,a+.005,b+.005,.022,orange);
    if(!beam){
      box(0,0,0,a+.01,.034,b+.012,steel);
      for(const side of [-1,1]){
        box(0,side*(b+.002),.075,.124,.005,.095,white);
        for(let j=-2;j<=2;j++)box(j*.034,side*(b+.008),.075,.008,.004,.055,steel);
        for(const x of [-1,1])box(x*.475,side*b,0,.025,.016,.44,orange);
      }
    }else{
      for(const side of [-1,1]){
        box(side*1.95,0,0,.052,.211,.211,steel);
        box(0,side*(b+.003),0,1.89,.004,.028,white);
      }
    }
    for(const x of beam?[-1.2,1.2]:[-.3,.3]){
      box(x,0,0,.043,b+.013,b+.014,dark);
      box(x,0,b+.02,.068,.071,.021,steel);
      if(beam&&!f.branches&&hook&&f.attached)cable(at(x,0,b+.03),hook,amber,1.7);
    }
    if(cam.focal*r.project(cargo).q<5)r.line(cargo,cargo,amber,6,.001);
  }
  if(f.attached===false&&!f.ropeVisible)return;
  if(hook){at=transform(hook,axes());cylinder(0,0,0,.062,.14,orange);cylinder(0,0,.14,.05,.052,steel);}
  function sling(points,branch=false){
    if(points.length<2)return;
    const path=projectedPath(r,ropePath(points,r,clear,branch));
    for(const p of path)if(p)p.width=clamp(.024*cam.focal*p.q,branch?1.7:1.55,5);
    r.stroke(path,branch?amber:white,1.55,dark);
  }
  function markers(points){
    if(options.debugNodes===true){
      for(let i=1;i<points.length-1;i++)r.line(points[i],points[i],amber,3,.0003);
    }
  }
  if(config.kind==='beam'&&f.branches){
    for(const branch of f.branches)if(!branch.broken){
      sling(branch.nodes,true);markers(branch.nodes);
    }
  }
  const rope=nodes?.length>1?nodes:hook?[drone,hook]:[];
  const cut=f.breakIndex;
  if(Number.isInteger(cut)&&cut>=0&&cut<rope.length-1){
    sling(rope.slice(0,cut+1));sling(rope.slice(cut+1));
  }else sling(rope);
  markers(rope);
}
