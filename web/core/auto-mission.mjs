import { aircraftProfile } from './aircraft.mjs';

const phases={prelift:'自动离地',align:'自动对正',tension:'自动张紧',lift:'自动起吊',cruise:'自动巡航',lower:'自动放货',settle:'自动稳载',release:'自动脱钩'};
const neutral={mode:'gps',forward:0,right:0,up:0,yaw:0,release:false};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x)),horizontal=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

export function autoMission(flight,route,config){
  const aircraft=aircraftProfile(config.aircraft),{control}=aircraft;
  const loadWeight=(config.mass??20)*9.81,tensionLimit=2*loadWeight,swingLimit=15;
  const start=flight.snapshot(),origin=route.origin??route.waypoints[0]??start.cargo;
  const preliftZ=Math.max(start.drone.z,start.hook?.z??start.drone.z)+1.4;
  // A first estimate of safe take-up speed, scaled by the line impedance sqrt(k*m).
  // The controller still measures actual slack, load transfer and substep peaks.
  const stiffness=(config.EA??100000)/(config.length??6);
  const pickupFactor=.5*Math.sqrt(Math.min(1,(config.mass??20)/20));
  const pickup=clamp(pickupFactor*loadWeight/Math.sqrt(stiffness*((config.mass??20)+aircraft.hookMass)),.03,.25);
  const lag=1/control.verticalGain+control.thrustTau;
  const brake=Math.min(1.8,control.verticalAccel*.6);
  const end=route.waypoints.at(-1);
  let stage='prelift',index=1,entered=0,stableSince=null,releaseTick=null,fault='',swingExceeded=false,peakSwing=0,vxCmd=0,vyCmd=0,lastCommandTime=start.time;
  function annotate(frame){
    const auto={stage,waypoint:route.kind==='none'?null:Math.min(index,Math.max(0,route.waypoints.length-1)),stageElapsed:Math.max(0,frame.time-entered),settledFor:stableSince===null?0:Math.max(0,frame.time-stableSince),releaseSent:releaseTick!==null,fault:fault||null,dangerous:swingExceeded,peakSwing,limits:{tension:tensionLimit,swing:swingLimit,maxAgl:route.criteria?.maxAgl??120}};
    if(route.kind==='none')return {...frame,phase:'航线规划无解',error:route.reason,auto:{...auto,stage:'no-route'}};
    if(fault)return {...frame,phase:'自动任务中止',error:fault,auto};
    if(frame.done||frame.error||frame.rupture)return {...frame,auto};
    return {...frame,phase:phases[stage],auto};
  }
  let latest=annotate(start);const missionTime=Math.max(240,route.horizontalDistance/1.5+360);
  function enter(next,time){stage=next;entered=time;stableSince=null;vxCmd=vyCmd=0;}
  function settled(condition,time,duration){stableSince=condition?(stableSince??time):null;return stableSince!==null&&time-stableSince>=duration;}
  function heightStick(delta,maxSpeed){if(Math.abs(delta)<.06)return 0;const limit=delta>0?control.climbSpeed:control.descentSpeed;return clamp(delta*1.15,-Math.min(maxSpeed,limit),Math.min(maxSpeed,limit))/limit;}
  function xyStick(frame,p,maxSpeed,accel=.55){
    const now=frame.time,dt=clamp(now-lastCommandTime,1/240,.05);lastCommandTime=now;
    const dx=p.x-frame.drone.x,dy=p.y-frame.drone.y,d=Math.hypot(dx,dy);
    const windSpeed=Math.hypot(frame.wind?.x??0,frame.wind?.y??0);
    const windLimit=clamp(4.2-.6*Math.max(0,windSpeed-8),1.8,4.2);
    const swing=frame.swing??0,rate=Math.abs(frame.swingRate??0);
    maxSpeed=Math.min(maxSpeed,control.speed,windLimit);
    if(swing>12||rate>18){maxSpeed=Math.min(maxSpeed,1.8);accel=Math.min(accel,.18);}
    else if(swing>9||rate>12){maxSpeed=Math.min(maxSpeed,2.8);accel=Math.min(accel,.35);}
    let speed=Math.min(maxSpeed,Math.sqrt(1.35*accel*d),d*.95);
    const tx=d>.05?dx/d*speed:0,ty=d>.05?dy/d*speed:0,dvx=tx-vxCmd,dvy=ty-vyCmd,dv=Math.hypot(dvx,dvy),maxDv=accel*dt;
    if(dv>maxDv){vxCmd+=dvx/dv*maxDv;vyCmd+=dvy/dv*maxDv;}else{vxCmd=tx;vyCmd=ty;}
    const yaw=frame.yaw||0;return {forward:(vxCmd*Math.sin(yaw)+vyCmd*Math.cos(yaw))/control.speed,right:(vxCmd*Math.cos(yaw)-vyCmd*Math.sin(yaw))/control.speed};
  }
  function safety(axes){
    const swing=Math.max(latest.swing??0,latest.peakSwing??0),tension=latest.tension??0,agl=latest.agl,maxAgl=route.criteria?.maxAgl??120;
    if(swing>swingLimit){swingExceeded=true;peakSwing=Math.max(peakSwing,swing);}
    if(tension>tensionLimit*1.005){fault='索张力超过载荷重量的 2 倍自动安全限值';return {...neutral};}
    if(Number.isFinite(agl)&&agl>maxAgl+.3){fault='机体离地高度超过 120 m 自动安全限值';return {...neutral};}
    if(tension>tensionLimit*.82&&axes.up>0)axes.up=0;if(Number.isFinite(agl)&&agl>maxAgl-.12&&axes.up>0)axes.up=0;return axes;
  }
  function command(){
    if(latest.done||latest.error||latest.rupture)return {...neutral};
    const {time,drone,droneVelocity,cargoVelocity,cargoOmega,clearance,grounded,taut,slack}=latest;
    const target=route.waypoints[Math.min(index,route.waypoints.length-1)]??end;
    const hv=Math.hypot(droneVelocity.x,droneVelocity.y),loadSpeed=Math.hypot(cargoVelocity.x,cargoVelocity.y,cargoVelocity.z),loadSpin=Math.hypot(cargoOmega.x,cargoOmega.y,cargoOmega.z),delta=time-entered,axes={...neutral};
    const liftTarget=route.waypoints[0]?.z??drone.z;
    const stageLimit=stage==='lift'?Math.max(70,(liftTarget-drone.z)/Math.max(.5,control.climbSpeed)+25):stage==='cruise'?missionTime:stage==='lower'?120:70;
    if(delta>stageLimit){fault=`${phases[stage]}超时，自动任务停止`;return {...neutral};}
    if(stage==='prelift'){axes.up=heightStick(preliftZ-drone.z,1.5);if(settled(Math.abs(preliftZ-drone.z)<.15&&Math.abs(droneVelocity.z)<.18,time,.35))enter('align',time);}
    else if(stage==='align'){Object.assign(axes,xyStick(latest,origin,1.5,.8));axes.up=heightStick(preliftZ-drone.z,.45);if(settled(horizontal(drone,origin)<.25&&hv<.2,time,.35))enter('tension',time);}
    else if(stage==='tension'){
      Object.assign(axes,xyStick(latest,origin,.25,.12));
      // The speed loop cannot brake instantaneously. Reserve its run-out before
      // using the remaining chord slack for acceleration-limited braking.
      const remaining=Math.max(0,slack-lag*Math.max(0,droneVelocity.z));
      const speed=Math.sqrt(pickup**2+2*brake*remaining);
      axes.up=Math.min(1,speed/control.climbSpeed);
      // The hook can already hang from a tight main line with both legs still loose.
      if(taut&&!grounded&&clearance>.025)enter('lift',time);
    }
    else if(stage==='lift'){
      const first=route.waypoints[0];
      // Hold the pickup point against wind during vertical lift. Wait for both
      // altitude and horizontal position to settle before starting the route.
      Object.assign(axes,xyStick(latest,first,control.speed,.72));
      const climb=Math.min(control.climbSpeed,pickup+1.6*delta);
      axes.up=heightStick(first.z-drone.z,climb);
      if(settled(!grounded&&horizontal(drone,first)<.75&&Math.abs(first.z-drone.z)<.35&&hv<.32&&Math.abs(droneVelocity.z)<.3,time,.25))enter('cruise',time);
    }
    else if(stage==='cruise'){
      // A profile sample is not a stop. Brake for the next turn or destination,
      // and interpolate altitude along the current horizontal segment.
      const points=route.waypoints,prev=points[index-1];
      const len=horizontal(prev,target),dx=(target.x-prev.x)/len,dy=(target.y-prev.y)/len;
      const along=(drone.x-prev.x)*dx+(drone.y-prev.y)*dy;
      let stop=index;
      while(stop+1<points.length){
        const next=points[stop+1],p=points[stop];
        if((next.x-p.x)*dx+(next.y-p.y)*dy<horizontal(next,p)*.9999)break;
        stop++;
      }
      const slope=(target.z-prev.z)/len;
      // Look through the straight run before setting speed: route samples may
      // hide a steeper climb just beyond the current waypoint.
      let gradeSpeed=4.2,distanceToGrade=Math.max(0,len-along);
      for(let i=index;i<=stop;i++){
        const a=points[i-1],b=points[i],d=horizontal(a,b),grade=(b.z-a.z)/d;
        if(Math.abs(grade)>1e-6){
          const segmentSpeed=(grade>0?control.climbSpeed:control.descentSpeed)*.72/Math.abs(grade);
          const brakingSpeed=i===index?segmentSpeed:Math.sqrt(segmentSpeed**2+2*.72*distanceToGrade);
          gradeSpeed=Math.min(gradeSpeed,brakingSpeed);
        }
        distanceToGrade+=d;
      }
      Object.assign(axes,xyStick(latest,points[stop],Math.min(4.2,gradeSpeed),.72));
      const z=prev.z+slope*clamp(along,0,len);
      const vz=(z-drone.z)*1.2+slope*(droneVelocity.x*dx+droneVelocity.y*dy);
      axes.up=clamp(vz/(vz>0?control.climbSpeed:control.descentSpeed),-1,1);
      if(index<points.length-1){
        if(stop>index?along>=len:horizontal(drone,target)<.5&&hv<.65)index++;
      }else if(horizontal(drone,end)<Math.max(3,(config.length??6)*.25)&&hv<.65&&latest.inB&&loadSpeed<Math.min(2,.8+.04*(config.length??6)))enter('lower',time);
    }
    else if(stage==='lower'){Object.assign(axes,xyStick(latest,end,.85,.32));if(grounded)enter('settle',time);else axes.up=-Math.min(control.descentSpeed,1.55,Math.max(.3,clearance*.62))/control.descentSpeed;}
    else if(stage==='settle'){Object.assign(axes,xyStick(latest,end,.45,.22));if(!grounded)enter('lower',time);else if(settled(latest.inB&&loadSpeed<=.075&&loadSpin<=.045&&Math.hypot(hv,droneVelocity.z)<.14,time,.6))enter('release',time);}
    else if(stage==='release'){if(releaseTick===null){axes.release=true;releaseTick=time;}else if(time-releaseTick>.35){releaseTick=null;enter('settle',time);}}
    if(time>missionTime)fault='自动任务达到总时限';return safety(axes);
  }
  function step(axes){if(!latest.done&&!latest.error)latest=annotate(flight.step(fault?neutral:axes));return latest;}
  return {command,step,snapshot:()=>structuredClone(latest)};
}
