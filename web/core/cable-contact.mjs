import { vec, add, sub, mul, dot, cross, norm, rotate, UP } from './rigid.mjs';
import { unit, mix, segmentPair, boxContact, terrainQuery } from './cable-geometry.mjs';

export const emptyContact = () => ({ ground:false, cargo:false, self:false, branch:false, sliding:false });
const read = (a,i) => vec(a[3*i],a[3*i+1],a[3*i+2]);
const write = (a,i,p) => a.set([p.x,p.y,p.z],3*i);
const inverse = ([x,y,z,w]) => [-x,-y,-z,w];
const axes = ['x','y','z'];

// Match the exponential drift used by rigid.mjs without mutating the body.
function cargoFrame(load,time) {
  const origin = add(load.p,mul(load.v,time));
  const speed = norm(load.omega), half = speed*time/2;
  const u = speed ? mul(load.omega,Math.sin(half)/speed) : vec();
  const dq = [u.x,u.y,u.z,Math.cos(half)];
  const back = inverse(dq), local = inverse(load.q);
  return {
    position: p => add(origin,rotate(dq,rotate(load.q,p))),
    local: p => rotate(local,rotate(back,sub(p,origin))),
    world: n => rotate(dq,rotate(load.q,n)),
  };
}

// A deterministic imperfection selects a bending plane only under compression.
// A slack initial span gets a turn of helix with the exact material length.
function transverse(axis) {
  return unit(cross(axis,Math.abs(axis.z) < 0.9 ? UP : vec(1,0,0)));
}
function initialize(p,n,rest) {
  const line = sub(read(p,n),read(p,0)), span = norm(line)/n;
  if (span >= rest*(1-1e-10)) return;
  const axis = unit(line), a = transverse(axis), b = cross(axis,a);
  const r = Math.sqrt(rest*rest-span*span)/(2*Math.sin(Math.PI/n));
  for (let i=1; i<n; i++) {
    const angle = 2*Math.PI*i/n;
    write(p,i,add(read(p,i),add(mul(a,r*(1-Math.cos(angle))),mul(b,r*Math.sin(angle)))));
  }
}

export function createCableContact({ grid, load, site, branches = [], friction = 0.45 },
    { top, bottom, rest, rests, nodeMass, diameter, p, v, initialNodes }) {
  const n = p.length/3-1, radius = diameter/2, ground = grid && terrainQuery(grid);
  if (!Number.isFinite(friction) || friction < 0 || !radius || rests.some(length=>diameter>=length))
    throw RangeError('吊索接触摩擦系数或直径无效');
  const half = load && vec(site?.width/2,site?.depth/2,site?.height/2);
  if (load && !axes.every(k => Number.isFinite(half[k]) && half[k]>0))
    throw RangeError('吊索接触载荷尺寸无效');
  const skin = Math.min(0.0001, radius*0.025), clearance = radius+skin;
  const x = [], vel = [], cap = [], ports = { 0:top, [n]:bottom };
  const free = i => i>0 && i<n;
  const velocity = i => free(i) ? vel[i] : ports[i].velocity();
  // Branch index pairs follow the main cable. They are ports, never free nodes.
  const branchStarts = branches.map(({a,b},k) => {
    const j = n+1+2*k;
    ports[j] = a; ports[j+1] = b;
    return j;
  });
  if (!initialNodes) initialize(p,n,rest);
  let state, sliceDt;
  // When the bottom is a point on the moving box, its drift and contact
  // response share the box's rotation. An independent hook has its own port.
  const eyeLocal = load && rotate(inverse(load.q),sub(bottom.position(),load.p));
  const attached = load && !branches.length && Math.abs(Math.max(...axes.map(k => Math.abs(eyeLocal[k])-half[k]))) < 1e-7;

  // Use barycentric weights for both the impulse and the split positional
  // correction. A contact on the load also updates angular momentum.
  function resolve(kind,weights,normal,depth,body,bodyWeight = 1) {
    state[kind] = true;
    let relative = body ? mul(body.velocity(),-bodyWeight) : vec(), movable = 0;
    for (const [i,w] of weights) {
      relative = add(relative,mul(velocity(i),w));
      if (free(i)) movable += w*w;
    }
    function inverseMass(dir) {
      let inv = movable/nodeMass + (body ? bodyWeight*bodyWeight*body.invMass(dir) : 0);
      for (const [i,w] of weights) if (!free(i)) inv += w*w*ports[i].invMass(dir);
      return inv;
    }
    const approach = dot(relative,normal), inv = inverseMass(normal);
    if (approach < 0 && inv > 0) {
      const jn = -approach/inv;
      const slip = sub(relative,mul(normal,approach)), speed = norm(slip);
      let frictionImpulse = vec();
      if (speed > 1e-10) {
        const tangent = mul(slip,1/speed), stop = speed/inverseMass(tangent);
        frictionImpulse = mul(tangent,-Math.min(stop,friction*jn));
        if (stop > friction*jn && speed>0.001) state.sliding = true;
      }
      const j = add(mul(normal,jn),frictionImpulse);
      for (const [i,w] of weights) {
        if (free(i)) {
          vel[i] = add(vel[i],mul(j,w/nodeMass));
          // Cancel the already integrated tangential drift for sticking contacts.
          x[i] = add(x[i],mul(frictionImpulse,w*sliceDt/nodeMass));
        } else if (w) ports[i].impulse(mul(j,w));
      }
      if (body) body.impulse(mul(j,-bodyWeight));
    }
    if (movable > 1e-12 && depth > 0) {
      for (const [i,w] of weights) if (free(i))
        x[i] = add(x[i],mul(normal,w*depth/movable));
    }
    return depth;
  }

  function environment(i,frame) {
    let correction = 0;
    if (ground) {
      const hit = ground(x[i],x[i+1],clearance);
      if (hit) correction = resolve('ground',[[i,1-hit.t],[i+1,hit.t]],hit.normal,clearance-hit.distance);
    }
    if (frame) {
      const a = frame.local(x[i]), b = frame.local(x[i+1]);
      // Only trim the short ferrule touching a face. A raised beam hook
      // receives the full capsule test, including the last segment.
      const eye = attached && i===n-1;
      const portion = eye ? Math.max(0.5,1-10*radius/norm(sub(a,b))) : 1;
      let hit = boxContact(a,eye ? mix(a,b,portion) : b,half,clearance);
      if (eye && !hit) {
        // An eye close to an edge can exit another face inside the ferrule.
        // Keep the centreline outside even in the radius-exempt interval.
        const faces = axes.filter(k => Math.abs(eyeLocal[k]) >= half[k]-1e-7);
        if (faces.every(k => Math.sign(eyeLocal[k])*a[k] < half[k])) {
          const normal = vec();
          const k = faces[0];
          normal[k] = Math.sign(eyeLocal[k]);
          hit = { t:0, normal, point:eyeLocal, distance:dot(normal,a)-half[k] };
        }
      }
      if (hit) {
        const t = hit.t*portion, normal = frame.world(hit.normal);
        // Combine the eye's +t J and the surface's -J on the same body.
        const depth = eye
          ? resolve('cargo',[[i,1-t]],normal,clearance-hit.distance,
              load.point(mul(sub(hit.point,mul(eyeLocal,t)),1/(1-t))),1-t)
          : resolve('cargo',[[i,1-t],[i+1,t]],normal,clearance-hit.distance,load.point(hit.point));
        correction = Math.max(correction,depth);
      }
    }
    return correction;
  }

  function selfContact(i,j) {
    // A branch can move again when the outer solver lands its hook.
    const target = diameter + (j>n ? 4 : 2)*skin;
    const a = x[i], b = x[i+1], c = x[j], d = x[j+1];
    for (const k of axes) if (Math.max(a[k],b[k])+target < Math.min(c[k],d[k]) ||
      Math.max(c[k],d[k])+target < Math.min(a[k],b[k])) return 0;
    const {t,u,delta,distance} = segmentPair(a,b,c,d);
    if (distance > target) return 0;
    if (j>n) state.branch = true;
    const normal = distance > 1e-12 ? mul(delta,1/distance) : unit(cross(sub(b,a),sub(d,c)),transverse(unit(sub(b,a))));
    return resolve('self',[[i,1-t],[i+1,t],[j,u-1],[j+1,-u]],normal,target-distance);
  }

  // Keep compressed material in the mesh without pushing the two supports
  // apart. The upper limit only removes stretch added by these projections.
  function lengthLimit(i,j,lo,hi) {
    const line = sub(x[j],x[i]), d = norm(line);
    if (d>=lo && d<=hi+1e-12) return 0;
    const count = Number(free(i))+Number(free(j));
    if (!count) return 0;
    const axis = unit(line), error = (d<lo ? lo : hi)-d;
    const shift = mul(axis,error/count);
    if (free(i)) x[i] = sub(x[i],shift);
    if (free(j)) x[j] = add(x[j],shift);
    const speed = dot(sub(velocity(j),velocity(i)),axis);
    if (speed*error < 0 && d<lo && count===2) {
      const dv = mul(axis,speed/count);
      vel[i] = add(vel[i],dv);
      vel[j] = sub(vel[j],dv);
    }
    return Math.abs(error);
  }

  function bend(dt,cut) {
    if (cut<0 && norm(sub(x[n],x[0])) >= n*rest-1e-6) return;
    for (let i=1; i<n; i++) {
      if(i===cut||i===cut+1)continue;
      const left = sub(x[i],x[i-1]), right = sub(x[i+1],x[i]);
      const axis = unit(add(left,right)), tangent = transverse(axis);
      const angle = 2*Math.PI*i/n;
      const bias = add(mul(tangent,Math.cos(angle)),mul(cross(axis,tangent),Math.sin(angle)));
      const curvature = sub(unit(right),unit(left));
      const compression = Math.max(0,1-Math.min(norm(left)/rests[i-1],norm(right)/rests[i]));
      const seed = Math.min(1,compression*200)*Math.max(0,1-norm(curvature)*3);
      vel[i] = add(vel[i],mul(add(mul(curvature,0.6),mul(bias,seed*6)),dt));
    }
  }

  return function advance(dt,cut) {
    state = emptyContact();
    let speed = 0;
    for (let i=0; i<=n; i++) {
      x[i] = read(p,i);
      vel[i] = free(i) ? read(v,i) : ports[i].velocity();
      speed = Math.max(speed,norm(vel[i]));
    }
    bend(dt,cut);
    if (load) speed = Math.max(speed,norm(load.v)+norm(load.omega)*norm(half));
    for (const j of branchStarts) speed = Math.max(speed,norm(velocity(j)),norm(velocity(j+1)));
    const slices = Math.max(1,Math.ceil(dt*speed/radius));
    if (!(slices<=128)) throw RangeError('吊索接触扫掠步长过大');
    sliceDt = dt/slices;
    for (let s=1; s<=slices; s++) {
      const time = s*dt/slices;
      for (let i=1; i<n; i++) x[i] = add(x[i],mul(vel[i],sliceDt));
      x[0] = add(read(p,0),mul(top.velocity(),time));
      x[n] = add(read(p,n),mul(bottom.velocity(),time));
      for (let i=0; i<n; i++) cap[i] = Math.max(rests[i],norm(sub(x[i+1],x[i])));
      // Finish with contact-only passes: constraints on crowded coils can
      // otherwise push the preceding pair back through the collision skin.
      for (let pass=0; pass<32; pass++) {
        const frame = load && cargoFrame(load,time);
        if (attached) x[n] = frame.position(eyeLocal);
        let error = 0;
        if (pass<10) for (let k=0; k<n; k++) {
          const i = pass%2 ? n-1-k : k;
          if(i!==cut)error = Math.max(error,lengthLimit(i,i+1,0.994*rests[i],cap[i]));
          if (i+2<=n && i!==cut && i+1!==cut) error = Math.max(error,lengthLimit(i,i+2,0.25*Math.min(rests[i],rests[i+1]),Infinity));
        }
        for (let i=0; i<n; i++) if(i!==cut) for (let j=i+2; j<n; j++) if(j!==cut)
          error = Math.max(error,selfContact(i,j));
        for (const [k,j] of branchStarts.entries()) {
          if(branches[k].broken)continue;
          x[j] = add(ports[j].position(),mul(velocity(j),time));
          x[j+1] = add(ports[j+1].position(),mul(velocity(j+1),time));
          for (let i=0; i<n-1; i++) if(i!==cut)error = Math.max(error,selfContact(i,j));
        }
        for (let i=0; i<n; i++) if(i!==cut)error = Math.max(error,environment(i,frame));
        if (error < 1e-6) break;
      }
    }
    for (let i=1; i<n; i++) { write(p,i,x[i]); write(v,i,vel[i]); }
    return state;
  };
}
