import { vec, add, sub, mul, dot, norm, cross, rotate, boxInertia, createBody } from './rigid.mjs';
import { surface } from './terrain.mjs';

// Solve 0 <= j ⟂ Wj - rhs >= 0. Trying both single-leg sets explicitly
// avoids a left/right bias when an eye unloads or the beam first lifts.
function impulses(a, b, c, x, y) {
  if (x <= 0 && y <= 0) return [0, 0];
  if (x > 0 && b*x >= a*y) return [x/a, 0];
  if (y > 0 && b*y >= c*x) return [0, y/c];
  const det = a*c - b*b;
  return [(c*x-b*y)/det, (a*y-b*x)/det];
}

// A translating junction with two massless tension-only legs. The only
// rotational DOFs seen at the lower ends belong to the same rigid beam.
export function createBridle(load, site, hookMass, {
  loadOffset = 0, EA = 100000, damping = 100, branchBreakForce = 0, breakDelay = 0.02,
} = {}) {
  if (site.eyes?.length !== 2) throw RangeError('双分支需要两个吊耳');
  if (!Number.isFinite(EA) || EA <= 0 || !Number.isFinite(damping) || damping < 0)
    throw RangeError('分支刚度或阻尼无效');
  if (!(Number.isFinite(hookMass) && hookMass > 0)) throw RangeError('独立吊钩质量必须为有限正数');
  if (!Number.isFinite(branchBreakForce) || branchBreakForce < 0 || !Number.isFinite(breakDelay) || breakDelay < 0)
    throw RangeError('分支断裂参数无效');
  const hook = createBody(hookMass, vec(1,1,1), add(site.hook,vec(loadOffset)));
  const bottom = hook.point(vec());
  const inertia = boxInertia(load.mass,site.width,site.depth,site.height);
  const legs = site.eyes.map(eye => {
    const local = sub(eye,site.center);
    return { local, point: load.point(local), rest: norm(sub(hook.p,eye)),
      tension: 0, excess: 0, broken: false };
  });
  const ports = legs.map(leg => ({ a: bottom, b: leg.point, get broken(){return leg.broken;} }));
  let failed = '';

  function step(dt,t = 0) {
    const [qx,qy,qz,qw] = load.q;
    const [l,r] = legs.map(({local,point,rest}) => {
      const d = sub(hook.p,point.position()), length = norm(d);
      if (length < 1e-10) return {n:vec(), arm:vec(), diag:1, rhs:0};
      const n = mul(d,1/length);
      const arm = cross(local, rotate([-qx,-qy,-qz,qw], n));
      // Backward Euler axial spring. Damp only the change in positive
      // extension, so a moving but still slack leg cannot transmit force.
      const k = EA/rest, h = k*dt+damping, e = length-rest;
      const rhs = dot(n,sub(hook.v,point.velocity())) + (e < 0 ? e/dt : k*e/h);
      const diag = 1/hook.mass + point.invMass(n) + 1/(dt*h);
      return { n, arm, diag, rhs };
    });
    // Shared translational response plus (r1 × n1)ᵀ I⁻¹ (r2 × n2) in body axes.
    const coupling = dot(l.n,r.n)*(1/hook.mass + 1/load.mass)
      + l.arm.x*r.arm.x/inertia.x + l.arm.y*r.arm.y/inertia.y + l.arm.z*r.arm.z/inertia.z;
    const j = legs[0].broken || legs[1].broken
      ? [legs[0].broken ? 0 : Math.max(0,l.rhs/l.diag), legs[1].broken ? 0 : Math.max(0,r.rhs/r.diag)]
      : impulses(l.diag,coupling,r.diag,l.rhs,r.rhs);
    for (let i=0; i<2; i++) {
      const leg = legs[i];
      if (leg.broken) continue;
      const impulse = mul(i ? r.n : l.n, j[i]);
      leg.point.impulse(impulse);
      bottom.impulse(mul(impulse,-1));
      leg.tension = j[i]/dt;
      if (branchBreakForce > 0 && leg.tension >= branchBreakForce) {
        leg.excess += dt;
        if (leg.excess + 1e-12 >= breakDelay) {
          leg.broken = true;
          leg.rupture = { time:t+dt, duration:leg.excess, limit:branchBreakForce, force:leg.tension };
        }
      } else leg.excess = 0;
    }
    if (legs.some(leg => leg.broken)) {
      const side = legs.every(leg => leg.broken) ? '双' : legs[0].broken ? '左' : '右';
      failed = `${side}分支吊带持续超限断裂`;
    }
  }

  // When the main line pays out the junction can settle on the beam.
  // Project the centre out of the expanded box and exchange a normal impulse
  // with the moving face. The eye contacts themselves are intentional.
  function contact(grid) {
    const radius = 0.025;
    const [x,y,z,w] = load.q;
    const p = rotate([-x,-y,-z,w], sub(hook.p,load.p));
    const gaps = vec(site.width/2-Math.abs(p.x),site.depth/2-Math.abs(p.y),site.height/2-Math.abs(p.z));
    const axis = gaps.x < gaps.y && gaps.x < gaps.z ? 'x' : gaps.y < gaps.z ? 'y' : 'z';
    const depth = gaps[axis]+radius;
    if (depth > 0) {
      const normal = vec();
      normal[axis] = p[axis] < 0 ? -1 : 1;
      const n = rotate(load.q,normal), face = load.point(add(p,mul(normal,gaps[axis])));
      hook.p = add(hook.p,mul(n,depth));
      const approach = dot(n,sub(face.velocity(),hook.v));
      if (approach > 0) {
        const j = mul(n,approach/(1/hook.mass+face.invMass(n)));
        bottom.impulse(j);
        face.impulse(mul(j,-1));
      }
    }
    const ground = surface(grid,hook.p.x,hook.p.y);
    if (!ground) throw RangeError('吊钩越界或覆盖无效地形');
    const n = vec(...ground.normal);
    const gap = (hook.p.z-ground.z)*n.z-radius;
    if (gap < 0) {
      hook.p = add(hook.p,mul(n,-gap));
      hook.v = sub(hook.v,mul(n,Math.min(0,dot(n,hook.v))));
    }
  }

  function snapshot(done = false) {
    return legs.map(({point,tension,broken,rupture}) => ({
      nodes: [bottom.position(),point.position()], tension: done ? null : tension, broken,
      ...(broken && { rupture: { ...rupture } }),
    }));
  }
  return { hook, bottom, ports, step, contact, snapshot, get failed() { return failed; },
    get allBroken(){return legs.every(leg=>leg.broken);} };
}
