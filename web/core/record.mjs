// A recording owns independent solver snapshots. Saved flights share the same
// navigation functions but have no solver or mutable simulation clock.
export const FORMAT_VERSION=2;
const metrics={tension:'peakTension',bottomTension:'peakBottomTension',swing:'peakSwing'};
const axesKeys=['forward','right','up','yaw','mode','release','layout','east','north'];

function playback(record){
  const {samples}=record;
  function indexAt(time){
    let l=0,r=samples.length;
    while(l+1<r){const m=(l+r)>>1;if(samples[m].time<=time)l=m;else r=m;}
    return l;
  }
  function at(time){return time>=record.latest.time?record.latest:samples[indexAt(time)];}
  function adjacent(frame,direction){
    const i=indexAt(frame.time), offset=direction>0?1:samples[i].time<frame.time?0:-1;
    return samples[Math.max(0,i+offset)]||record.latest;
  }
  // Cache only sampled positions. An event or peak protects a vertex during
  // screen-space simplification, without changing frozen historical snapshots.
  const positions=[];
  let eventIndex=0;
  function trail(frame){
    const n=indexAt(frame.time),count=n+Number(samples[n].time<frame.time);
    while(positions.length<count){
      const sample=samples[positions.length];
      while(record.events[eventIndex]?.time<sample.time)eventIndex++;
      positions.push(record.events[eventIndex]?.time===sample.time?{...sample.drone,keep:true}:sample.drone);
    }
    const path=positions.slice(0,count);
    // Peak values may belong to a 480 Hz substep. Their stored pose belongs
    // to the enclosing tick. Insert once per tick, from right to left.
    const marked=new Map();
    for(const peak of Object.values(record.peaks)){
      const t=peak.tickTime??peak.time;
      if(t<frame.time)marked.set(t,peak.drone);
    }
    for(const [t,p] of [...marked].sort((a,b)=>b[0]-a[0])){
      const i=indexAt(t);
      if(samples[i].time===t)path[i]={...path[i],keep:true};
      else path.splice(i+1,0,{...p,keep:true});
    }
    path.push(frame.drone);return path;
  }
  return Object.assign(record,{at,adjacent,trail});
}

export function makeRecord(flight, scenario) {
  const initial=flight.snapshot(), samples=[initial], events=[initial], controls=[], peaks={};
  let latest=initial, ticks=0, fraction=0;
  function measure(frame){
    for(const field in metrics){
      const name=metrics[field], sub=frame[name], current=frame[field];
      const useSub=Number.isFinite(sub)&&(!Number.isFinite(current)||sub>=current);
      const value=useSub?sub:current;
      if(!Number.isFinite(value)||value<=(peaks[field]?.[field]??-Infinity))continue;
      // A substep supplies a scalar and time. Keep the enclosing 120 Hz pose
      // and the unmodified end-of-tick reading alongside the jump target.
      peaks[field]=useSub?{...frame,[field]:value,time:frame[name+'Time']??frame.time,
        tickTime:frame.time,tickValue:current}:frame;
    }
  }
  measure(initial);
  function advance(seconds,input){
    if(!Number.isFinite(seconds)||seconds<0)throw RangeError('无效时间');
    fraction+=seconds*120;
    const count=Math.floor(fraction+1e-9);
    fraction-=count;
    for(let i=0;i<count&&!latest.done&&!latest.error;i++){
      const axes=input();
      if(axes===null)break; // Input source paused; do not advance past the interruption.
      const previous=controls.at(-1);
      if(!previous||axesKeys.some(k=>axes[k]!==previous[k]))controls.push({...axes,tick:ticks});
      const frame=flight.step(axes)??flight.snapshot();ticks++;
      const changed=frame.phase!==latest.phase||frame.attached!==latest.attached||
        frame.auto?.waypoint!==latest.auto?.waypoint||!!frame.cargoDamage!==!!latest.cargoDamage||
        frame.grounded!==latest.grounded||frame.mode!==latest.mode||frame.tilted!==latest.tilted||
        ['ground','cargo','self','branch'].some(k=>!!frame.contactState?.[k]!==!!latest.contactState?.[k])||
        !!frame.rupture!==!!latest.rupture||frame.breakIndex!==latest.breakIndex||
        frame.branches?.some((branch,i)=>branch.broken!==latest.branches?.[i]?.broken)||
        !!(axes.release&&frame.notice)||!!frame.error||frame.done;
      if(changed)events.push(frame);
      if(ticks%4===0||changed)samples.push(frame);
      measure(frame);latest=frame;
    }
    return latest;
  }
  const modelVersion=flight.modelVersion??scenario?.modelVersion??(initial.droneQ?'coupled':'legacy');
  return playback({formatVersion:FORMAT_VERSION,modelVersion,readOnly:false,
    scenario:structuredClone(scenario),samples,events,controls,peaks,advance,
    get latest(){return latest;}, get ticks(){return ticks;}});
}

const optional=['droneQ','cargoQ','droneOmega','cargoOmega','nodes','bottomTension','wind','mode',
  'thrust','tilted','sticks','swingRate','peakTension','peakBottomTension','peakSwing',
  'peakTensionTime','peakBottomTensionTime','peakSwingTime'];
function freeze(value){
  if(value&&typeof value==='object'&&!Object.isFrozen(value)){
    Object.freeze(value);
    for(const key of Object.keys(value))freeze(value[key]);
  }
  return value;
}

// Takes ownership of decoded data. Never infer an old flight's missing
// attitude, lower-end tension or wind from a newer model.
export function restoreRecord(data){
  const {formatVersion,modelVersion,scenario,ticks,latest,samples,events,controls,peaks={}}=data;
  if(![1,FORMAT_VERSION].includes(formatVersion))throw Error('历史记录格式版本不兼容');
  if(!samples?.length||!events?.length||!Array.isArray(controls)||!latest||!scenario?.config||
     !Number.isSafeInteger(ticks)||ticks<0||Math.abs(latest.time-ticks/120)>1e-7)
    throw Error('历史记录不完整');
  const missing=optional.filter(key=>!Object.hasOwn(latest,key)&&!samples.some(row=>Object.hasOwn(row,key)));
  function check(frame){
    if(!Number.isFinite(frame?.time)||frame.time<0||frame.time>latest.time+1e-8||
       ![frame.drone,frame.cargo,frame.hook].every(p=>p&&[p.x,p.y,p.z].every(Number.isFinite)))
      throw Error('历史帧时间或位置无效');
    for(const key of optional)if(!Object.hasOwn(frame,key))frame[key]=null;
  }
  check(latest);
  for(const rows of [samples,events,controls]){
    const key=rows===controls?'tick':'time';
    let previous=-1;
    for(const row of rows){
      if(key==='time')check(row);
      else if(!Number.isSafeInteger(row.tick)||row.tick>=ticks)throw Error('历史输入步号无效');
      if(previous<0?row[key]!==0:row[key]<=previous)throw Error('历史时间序列无效');
      previous=row[key];
    }
  }
  for(const frame of Object.values(peaks))check(frame);
  return freeze(playback({formatVersion,modelVersion,scenario,ticks,latest,samples,events,controls,peaks,
    readOnly:true,unavailable:missing,advance(){throw Error('历史记录只读，不能继续仿真');}}));
}
