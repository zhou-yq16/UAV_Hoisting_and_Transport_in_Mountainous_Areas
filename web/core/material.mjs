// End-to-end torsional spring for a taut cable. The tension solver owns the
// centreline. A free swivel transmits no torsional moment. SI units throughout.
import {vec,sub,dot,norm,mul} from './rigid.mjs';

export function createMaterial(drone,load,cable,config={}) {
  const {breakForce=0,breakDelay=.02,swivel=true,twistK=.35,twistDamping=.025}=config;
  if(![breakForce,breakDelay,twistK,twistDamping].every(x=>Number.isFinite(x)&&x>=0)||typeof swivel!=='boolean')
    throw RangeError('主索材料参数无效');
  const duration=new Float64Array(cable.tensions.length);
  let twist=0,torque=0,rupture=null;
  return {
    get rupture(){return rupture&&{...rupture};},
    get failed(){return rupture?`主索第 ${rupture.index+1} 段断裂（${rupture.force.toFixed(1)} N）`:'';},
    step(dt,t){
      if(rupture)return;
      if(breakForce>0){
        let peak=-1;
        for(let i=0;i<duration.length;i++){
          const force=cable.tensions[i];
          if(force<breakForce){duration[i]=0;continue;}
          duration[i]+=dt;
          if(duration[i]+1e-12>=breakDelay&&(peak<0||force>cable.tensions[peak]))peak=i;
        }
        if(peak>=0){
          rupture={index:peak,force:cable.tensions[peak],time:t+dt,duration:duration[peak],limit:breakForce};
          torque=0;return;
        }
      }
      if(swivel)return;
      const points=cable.nodes(),axis=sub(points[0],points.at(-1)),d=norm(axis);
      if(d<1e-6||cable.tensions.some(x=>x<=0)){
        torque=0;twist=0;return;
      }
      const u=mul(axis,1/d), rate=dot(sub(drone.omega,load.omega),u);
      twist+=rate*dt;
      torque=twistK*twist+twistDamping*rate;
      const j=mul(u,dt*torque);
      drone.kick(vec(),mul(j,-1));load.kick(vec(),j);
    },
    snapshot(){return {twist,torque,breakIndex:rupture?.index??-1,rupture:rupture&&{...rupture}};}
  };
}
