// SI, ENU. q rotates local right/forward/up into world coordinates.
export const vec = (x = 0, y = 0, z = 0) => ({ x, y, z });
export const add = (a, b) => vec(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a, b) => vec(a.x - b.x, a.y - b.y, a.z - b.z);
export const mul = (a, k) => vec(a.x * k, a.y * k, a.z * k);
export const dot = (a, b) => a.x*b.x + a.y*b.y + a.z*b.z;
export const cross = (a, b) => vec(a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x);
export const norm = a => Math.sqrt(dot(a, a));
export const limit = (a, max) => norm(a) > max ? mul(a, max / norm(a)) : a;
export const UP = vec(0, 0, 1);

export function rotate([x,y,z,w], a) {
  const u = vec(x,y,z), v = cross(u, a);
  return add(a, mul(add(mul(v, w), cross(u, v)), 2));
}

// Exp(omega*dt) acts on the left because omega is in world coordinates.
function advance([x,y,z,w], omega, dt) {
  const h = norm(omega) * dt / 2;
  if (!h) return [x,y,z,w];
  const r = mul(omega, Math.sin(h) * dt / (2*h)), c = Math.cos(h), u = vec(x,y,z);
  const v = add(add(mul(u,c), mul(r,w)), cross(r,u)), s = c*w - dot(r,u);
  const k = 1 / Math.sqrt(dot(v,v) + s*s);
  return [v.x*k, v.y*k, v.z*k, s*k];
}

export function boxInertia(mass, width, depth, height) {
  const a = width**2, b = depth**2, c = height**2;
  return mul(vec(b+c, a+c, a+b), mass / 12);
}

export function createBody(mass, inertia, position) {
  // Keeping angular momentum in world axes includes gyroscopic coupling
  // without inserting an extra omega x I*omega torque.
  const b = { mass, p: { ...position }, v: vec(), q: [0,0,0,1], L: vec(), omega: vec() };
  function inverse(moment) {
    const [x,y,z,w] = b.q;
    const m = rotate([-x,-y,-z,w], moment);
    return rotate(b.q, vec(m.x/inertia.x, m.y/inertia.y, m.z/inertia.z));
  }
  b.kick = (j, angularImpulse) => {
    b.v = add(b.v, mul(j, 1/mass));
    b.L = add(b.L, angularImpulse);
    b.omega = inverse(b.L);
  };
  b.drift = dt => {
    b.p = add(b.p, mul(b.v, dt));
    b.q = advance(b.q, b.omega, dt);
    b.omega = inverse(b.L);
  };
  b.point = local => {
    const arm = () => rotate(b.q, local);
    return {
      position: () => add(b.p, arm()),
      velocity: () => add(b.v, cross(b.omega, arm())),
      invMass(dir) {
        const axis = cross(arm(), dir);
        return 1/mass + dot(axis, inverse(axis));
      },
      impulse: j => b.kick(j, cross(arm(), j)),
    };
  };
  return b;
}

// Project accumulated contact impulses onto the unilateral normal and
// Coulomb disk. Multiple passes share the load across contacting corners.
export function resolveContacts(contacts, friction = 0.55) {
  for (const c of contacts) {
    c.jn = 0;
    c.jt = vec();
    c.inv = c.point.invMass(c.normal);
  }
  for (let pass = 0; pass < 10; pass++) {
    for (const c of contacts) {
      const { point, normal } = c;
      const jn = Math.max(0, c.jn - dot(point.velocity(), normal) / c.inv);
      if (jn === 0 && c.jn === 0) continue;
      point.impulse(mul(normal, jn - c.jn));
      c.jn = jn;
      const v = point.velocity(), slip = sub(v, mul(normal, dot(v, normal)));
      const speed = norm(slip);
      const delta = speed > 1e-10 ? mul(slip, -1 / point.invMass(mul(slip, 1/speed))) : vec();
      const jt = limit(add(c.jt, delta), friction * jn);
      point.impulse(sub(jt, c.jt));
      c.jt = jt;
    }
  }
}
