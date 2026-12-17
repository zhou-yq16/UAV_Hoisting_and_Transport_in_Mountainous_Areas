import { checkMass, surface, support } from './terrain.mjs';
import { createHull, land, landingDamage } from './rigid-contact.mjs';
import { inspectSite } from './rigging.mjs';
import { createCable } from './cable.mjs';
import { createBridle } from './bridle.mjs';
import { createMaterial } from './material.mjs';
import { aircraftProfile } from './aircraft.mjs';
import { vegetation } from './vegetation.mjs';
import { createWind } from './wind.mjs';
import { createController } from './coupled-control.mjs';
import { vec, add, sub, mul, norm, cross, rotate, UP, createBody, boxInertia, resolveContacts } from './rigid.mjs';

const HZ = 120, SUB = 4, DT = 1 / (HZ * SUB), G = 9.81, AIRFRAME_GROUND_CLEARANCE = 0.15, GROUND_LOAD_CLEARANCE = 1.5;

function drag(body, wind, area) {
  const relative = sub(wind, body.v);
  return mul(relative, 0.5 * wind.rho * area * norm(relative));
}

function lineError(grid, nodes, cut) {
  for (let i = 1; i < nodes.length; i++) {
    if (i-1===cut) continue;
    const a = nodes[i-1], b = nodes[i], d = sub(b,a);
    const n = Math.max(1, Math.ceil(Math.hypot(d.x,d.y)/0.5));
    for (let k = 0; k < n; k++) {
      const p = add(a, mul(d,(k+0.5)/n));
      const foot = support(grid,p.x,p.y,Math.max(0.01, Math.abs(d.x)/n), Math.max(0.01,Math.abs(d.y)/n));
      if (!foot) return '主索越界或覆盖无效地形';
    }
  }
  return '';
}

/** Each step consumes one input at 120 Hz. ENU metres, yaw clockwise from north (rad). */
export function createCoupledFlight(grid, config = {}) {
  const { kind = 'box', mass = 20, length = 6, windX = 0, windY = 0,
    mode = 'gps', offset = 0, loadOffset = 0 } = config;
  if (!(mass > 0 && Number.isFinite(mass) && Number.isFinite(1/mass))) throw RangeError('载荷质量必须为有限正数');
  if (!Number.isFinite(length) || length < 2 || length > 30) throw RangeError('主索长度须在 2–30 m');
  if (![windX, windY].every(Number.isFinite) || Math.hypot(windX,windY) > 12) throw RangeError('水平参考风速须在 0–12 m/s');
  if (!['gps','atti'].includes(mode)) throw RangeError('飞行模式无效');
  if (![offset,loadOffset].every(Number.isFinite) || Math.abs(offset) > 1 || Math.abs(loadOffset) > (kind === 'beam' ? 2 : 0.5)) throw RangeError('吊点偏移无效');
  const aircraft = aircraftProfile(config.aircraft);
  const linearDensity = config.linearDensity ?? 0.05;
  const rope = length * linearDensity;
  function limitError(z) {
    const {allowed, limit} = checkMass(grid.source === 'synthetic' ? 0 : z, {cargo: mass, rope, aircraft});
    if (limit === null) return '海拔超出 0–4500 m 范围';
    return allowed ? '' : '总质量超过当前海拔限值';
  }
  function airframeError(p) {
    const foot = support(grid, p.x, p.y, ...aircraft.footprint);
    if (!foot) return '机体越界或覆盖无效地形';
    return p.z < foot.bottom+(groundStart ? AIRFRAME_GROUND_CLEARANCE-.002 : 1e-9) ? '机体与地形碰撞' : '';
  }
  const groundStart = config.groundStart === true;
  function pad(id) {
    const p = grid?.pads?.find(p => p?.id === id);
    if (!p || ![p.x,p.y,p.z].every(Number.isFinite)) throw RangeError(`缺少有效平台 ${id}`);
    const site = inspectSite(grid,p.x,p.y,kind);
    if (!site.allowed) throw RangeError(`平台 ${id}：${site.reason}`);
    if (Math.abs(site.bottom - p.z) > 1e-6) throw RangeError(`平台 ${id} 高程与地形不符`);
    const suspended = add(site.hook, vec(loadOffset-offset,0,length));
    const droneStart = groundStart ? vec(p.x,p.y-site.depth/2-aircraft.footprint[1]/2-GROUND_LOAD_CLEARANCE,
      site.bottom+AIRFRAME_GROUND_CLEARANCE) : suspended;
    const reason = limitError(p.z) || limitError(suspended.z) || airframeError(droneStart);
    if (reason) throw RangeError(`平台 ${id}：${reason}`);
    return { site, droneStart };
  }
  const {site, droneStart} = pad('A'), target = pad('B').site.center;
  if (Math.max(Math.abs(site.center.x-target.x),Math.abs(site.center.y-target.y)) < 30)
    throw RangeError('A、B 平台重叠');
  const drone = createBody(aircraft.mass, vec(...aircraft.inertia), droneStart);
  let droneGrounded = groundStart;
  const split = kind === 'beam' && config.bridle === true;
  const loadMass = split ? mass : mass + aircraft.hookMass;
  const load = createBody(loadMass, boxInertia(loadMass,site.width,site.depth,site.height), site.center);
  const bridle = split ? createBridle(load,site,aircraft.hookMass,config) : null;
  const top = drone.point(vec(offset));
  const bottom = bridle?.bottom ?? load.point(vec(loadOffset,0,site.hook.z-site.center.z));
  function laidOutNodes() {
    if (!groundStart) return undefined;
    const count=config.segments??8, radius=(config.diameter??0.008)/2;
    if (!Number.isSafeInteger(count)||count<2) throw RangeError('吊索段数无效');
    const a=top.position(), b=bottom.position(), rest=length/count;
    // The shoulder brings the rope around the load's south face before it
    // crosses the top to the eye. Fit the excess on the apron as a broad bow.
    const shoulder=vec(b.x,site.center.y-site.depth/2-radius-.015,
      Math.max(site.bottom+site.height+radius+.002,b.z));
    const over=norm(sub(b,shoulder));
    const approach=Math.min(count-1,Math.max(1,Math.round(over/rest)));
    const groundCount=count-approach, budget=length-over;
    const direct=norm(sub(shoulder,a));
    if(direct+over>length+.01)throw RangeError('主索过短，无法在 A 场地地面预挂');
    function layout(width, dip) {
      const path=[a], distances=[0];
      for(let i=1;i<128;i++){
        const t=i/128, x=a.x+(shoulder.x-a.x)*t+width*Math.sin(Math.PI*t);
        const y=a.y+(shoulder.y-a.y)*t, ground=surface(grid,x,y);
        if(!ground)return null;
        const z=a.z+(shoulder.z-a.z)*t-dip*Math.sin(Math.PI*t);
        path.push(vec(x,y,Math.max(ground.z+radius+.001,z)));
      }
      path.push(shoulder);
      for(let i=1;i<path.length;i++)distances.push(distances[i-1]+norm(sub(path[i],path[i-1])));
      return {path,distances,total:distances.at(-1)};
    }
    let dip=site.height+1.2;
    while (dip>.001 && (layout(0,dip)?.total??Infinity)>budget) dip*=.5;
    let lo=0,hi=length;
    for(let i=0;i<28;i++){
      const width=(lo+hi)/2, candidate=layout(width,dip);
      if(candidate&&candidate.total<budget)lo=width;else hi=width;
    }
    const seed=layout(lo,dip);
    if(!seed)throw RangeError('起飞点周边缺少吊索铺设地面');
    const {path,distances,total}=seed;
    return Array.from({length:count+1},(_,i)=>{
      if(i>=groundCount)return add(shoulder,mul(sub(b,shoulder),(i-groundCount)/approach));
      const d=total*i/groundCount;
      let j=1;
      while(distances[j]<d)j++;
      return add(path[j-1],mul(sub(path[j],path[j-1]),(d-distances[j-1])/(distances[j]-distances[j-1])));
    });
  }
  const cable = createCable(top,bottom,{ ...config, length, linearDensity, gravity: G,
    initialNodes:laidOutNodes(),contact: {grid,load,site,branches:bridle?.ports ?? []} });
  const material = createMaterial(drone,load,cable,config);
  const wind = createWind(grid,config), fc = createController(drone, mode, aircraft);
  const forest = config.forestCollision ? vegetation(grid,config) : null;
  const scan = createHull(grid,load,site,target);
  let hull = scan(), tick = 0, done = false, error = '', notice = '', noticeUntil = 0, sticks = {};
  let peaks = { peakTension: 0, peakBottomTension: 0, peakSwing: groundStart ? null : 0,
    peakTensionTime: 0, peakBottomTensionTime: 0, peakSwingTime: groundStart ? null : 0 };
  let contacts = { ...cable.contactState }, rupture=null, cut=-1, impact=null, cargoDamage=null;
  let nodes = cable.nodes(), agl = droneStart.z - surface(grid,droneStart.x,droneStart.y).z;
  const looseLoad = () => cut>=0 || bridle?.allBroken;
  const tilted = () => rotate(load.q,UP).z < Math.cos(5*Math.PI/180) || (hull.grounded && !hull.supported);
  function phase() {
    if (done) return rupture ? '断裂后载荷撞地' : '交付完成';
    if (rupture) return looseLoad() ? '断裂后载荷下落' : '单侧吊带断裂';
    if (droneGrounded) return '地面待起飞';
    if (hull.grounded) return tilted() ? '接地倾斜' : hull.inB ? '落地待脱钩' : '接地待起吊';
    if (drone.v.z > 0.05) return '起吊上升';
    if (drone.v.z < -0.05) return '下降放货';
    return norm(drone.v) > 0.05 ? '吊运' : '悬停';
  }
  function lineState() {
    const d = sub(top.position(),bottom.position()), chord = norm(d);
    const slack = Math.max(0,length-chord);
    const suspended = !groundStart || (!hull.grounded && d.z>0 && slack<length*.06);
    const taut = !done && !rupture && suspended && (slack < 1e-8 || cable.bottomTension > 0.1);
    return { taut, slack: done||looseLoad() ? null : slack,
      swing: taut ? Math.atan2(Math.hypot(d.x,d.y),d.z)*180/Math.PI : null,
      // Angular speed of the line joining both attachment points, in deg/s.
      swingRate: taut && chord > 1e-9
        ? norm(cross(d,sub(top.velocity(),bottom.velocity())))/(chord*chord)*180/Math.PI : null };
  }
  function frame() {
    return { time: tick/HZ, phase: phase(), sticks: { ...sticks }, mode: fc.mode, yaw: fc.yaw,
      drone: { ...drone.p }, cargo: { ...load.p }, hook: bottom.position(),
      droneVelocity: { ...drone.v }, cargoVelocity: { ...load.v }, hookVelocity: bottom.velocity(),
      droneQ: drone.q.slice(), cargoQ: load.q.slice(), droneOmega: { ...drone.omega }, cargoOmega: { ...load.omega },
      thrust: fc.thrust, wind: { ...wind.sample(drone.p,tick/HZ) }, speed: norm(drone.v), agl,
      attached: !done&&!looseLoad(), done, error, notice, tilted: tilted(), grounded: hull.grounded, inB: hull.inB,
      droneGrounded, impact:impact&&{...impact}, cargoDamage:cargoDamage&&{...cargoDamage}, ropeVisible:!done||!!impact,
      clearance: hull.clearance, nodes, ...lineState(),
      contactState: { ...contacts }, ...material.snapshot(), rupture: rupture&&{...rupture},
      ...(bridle && { branches: bridle.snapshot(done) }),
      tension: done&&!impact ? null : cable.topTension, bottomTension: done&&!impact ? null : cable.bottomTension, ...peaks };
  }
  // The solver may partially advance before finding a bad terrain cell.
  // Keep the previous valid pose if terrain becomes undefined. Rupture and
  // impact have their own physical timestamps in the 120 Hz snapshots.
  let last = frame();
  const snapshot = () => structuredClone(last);
  function peak(key, value, time) {
    if (value !== null && (peaks[key] == null || value > peaks[key])) {
      peaks[key] = value;
      peaks[key+'Time'] = time;
    }
  }
  function integrate(substep) {
    const t = substep/(HZ*SUB), end = (substep+1)/(HZ*SUB);
    const air = drag(drone,wind.sample(drone.p,t),aircraft.dragArea);
    let controls=droneGrounded ? {mode:sticks.mode,up:Math.max(0,sticks.up||0)} : sticks;
    const thrust = fc.update(DT,controls,air,load.v,!hull.grounded&&!rupture);
    drone.kick(mul(add(add(thrust,air),vec(0,0,-drone.mass*G)),DT), mul(fc.torque,DT));
    const force = drag(load,wind.sample(load.p,t),site.width*site.height);
    force.z -= load.mass*G;
    load.kick(mul(force,DT), mul(load.omega,-DT*0.12*load.mass));
    if (bridle) bridle.hook.kick(vec(0,0,-bridle.hook.mass*G*DT),vec());
    const v = drone.v, L = drone.L;
    cable.step(DT,wind,t);
    for (const key in contacts) contacts[key] ||= cable.contactState[key];
    if (cut<0) material.step(DT,t);
    bridle?.step(DT,t);
    const mainBreak = material.rupture;
    if (mainBreak && cut<0) {
      cut=mainBreak.index;
      cable.sever(cut);
      rupture??={kind:'main',...mainBreak};
    }
    if (bridle?.failed && !rupture) {
      const broken=bridle.snapshot().filter(b=>b.broken);
      rupture={kind:'branch',time:end,branches:broken.map(b=>b.rupture)};
    }
    if (hull.grounded) resolveContacts(hull.contacts);
    if (droneGrounded) {
      // Flat platform reacts against vertical load and holds the skids until
      // positive collective overcomes weight and the cable's downward force.
      if (!(controls.up>0&&drone.v.z>1e-6)) {
        drone.v=vec();drone.kick(vec(),mul(drone.L,-1));
      } else droneGrounded=false;
    }
    drone.drift(DT);
    load.drift(DT);
    bridle?.hook.drift(DT);
    fc.measure(DT,mul(sub(drone.v,v),drone.mass/DT),mul(sub(drone.L,L),1/DT));
    const next = scan();
    if (!next) return '载荷越界或覆盖无效地形';
    if (rupture && next.grounded) {
      impact={time:end,speed:norm(load.v)};
      if (next.clearance<0)load.p=add(load.p,vec(0,0,-next.clearance));
      hull=scan()??next;
      resolveContacts(hull.contacts);
      done=true;
    } else {
      const allowDamage = Boolean(next.preparedPad);
      const damage = allowDamage ? landingDamage(next,hull.grounded) : null;
      const problem = land(load,next,hull.grounded,{allowDamage});
      hull=next;
      if(damage){
        cargoDamage={time:end,speed:Math.max(cargoDamage?.speed??0,damage.speed),
          penetration:Math.max(cargoDamage?.penetration??0,damage.penetration),
          horizontalSpeed:Math.max(cargoDamage?.horizontalSpeed??0,damage.horizontalSpeed),
          downwardSpeed:Math.max(cargoDamage?.downwardSpeed??0,damage.downwardSpeed)};
      }
      if(problem)return problem;
      bridle?.contact(grid);
    }
    peak('peakTension',cable.topTension,end);
    peak('peakBottomTension',cable.bottomTension,end);
    peak('peakSwing',lineState().swing,end);
    return '';
  }
  let stableTicks = 0;
  function stable() {
    return hull.preparedPad === 'B' && norm(load.v) <= 0.08 && norm(load.omega) <= 0.05;
  }
  function release() {
    if (hull.preparedPad !== 'B') notice = '请将载荷放在 B 平台内再脱钩';
    else if (norm(drone.v) > 0.15 || stableTicks < HZ/5)
      notice = '请先松杆停稳再脱钩';
    else {
      done = true;
      notice = '';
    }
    noticeUntil = tick + HZ/4;
  }
  function step(input = {}) {
    if (done || error) return snapshot();
    sticks = structuredClone(input);
    peaks = { peakSwing: null, peakSwingTime: null };
    for (const key in contacts) contacts[key] = false;
    const first = tick*SUB;
    tick++;
    try {
      for (let i = 0; i < SUB && !error && !done; i++) error = integrate(first+i);
      nodes = cable.nodes();
      if (!done && !droneGrounded) error ||= limitError(drone.p.z) || airframeError(drone.p);
      if (!error && !done && !rupture && !droneGrounded) {
        const gap=sub(top.position(),bottom.position());
        const tooClose=groundStart ? Math.abs(gap.z)<.5&&Math.hypot(gap.x,gap.y)<.6 : gap.z<=.5;
        if (tooClose) error='机体与吊钩间距不足';
      }
      if (!done) error ||= lineError(grid,nodes,cut);
      if (!error || impact) {
        const ground = surface(grid,drone.p.x,drone.p.y);
        agl = ground ? drone.p.z - ground.z : null;
      }
      if (!error && !done && forest) error = forest.collision(frame(),config);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      error = e.message;
    }
    if (error) {
      last = { ...last, time: tick/HZ, phase: '任务失败', error, sticks, notice: '' };
    } else {
      if (tick >= noticeUntil) notice = '';
      stableTicks = stable() ? stableTicks + 1 : 0;
      if (!rupture && sticks.release === true) release();
      if (impact) error='断裂后载荷撞地';
      last = frame();
    }
    return snapshot();
  }
  return { step, snapshot };
}
