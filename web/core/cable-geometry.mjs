// Narrow phase in metres. t and u are material coordinates on closed segments.
import { vec, add, sub, mul, dot, cross, norm, UP } from './rigid.mjs';
import { geometry, validCell } from './terrain.mjs';

const clamp = t => Math.max(0, Math.min(1, t));
export const mix = (a,b,t) => add(a,mul(sub(b,a),t));
export const unit = (v, fallback = UP) => {
  const d = norm(v);
  return d > 1e-12 ? mul(v,1/d) : fallback;
};

export function segmentPair(a,b,c,d) {
  const e = sub(b,a), f = sub(d,c), g = sub(a,c);
  const A = dot(e,e), B = dot(e,f), C = dot(f,f), D = dot(e,g), E = dot(f,g);
  const det = A*C-B*B;
  let t = det > 1e-14*A*C ? clamp((B*E-C*D)/det) : 0;
  const u = C ? clamp((B*t+E)/C) : 0;
  if (A) t = clamp((B*u-D)/A);
  const delta = sub(add(g,mul(e,t)),mul(f,u));
  return { t, u, delta, distance: norm(delta) };
}

const axes = ['x','y','z'];
// Squared distance to a local AABB is quadratic between slab crossings.
export function boxContact(a,b,h,r) {
  const d = sub(b,a), cuts = [0,1];
  let depth = Infinity, face, sign, tFace;
  for (const k of axes) {
    if (Math.min(a[k],b[k]) > h[k]+r || Math.max(a[k],b[k]) < -h[k]-r) return;
    for (const s of [-1,1]) {
      const gap = h[k]-Math.min(s*a[k],s*b[k]);
      if (gap < depth) {
        depth = gap; face = k; sign = s; tFace = s*d[k] >= 0 ? 0 : 1;
      }
      const t = (s*h[k]-a[k])/d[k];
      if (t > 0 && t < 1) cuts.push(t);
    }
  }
  cuts.sort((x,y) => x-y);
  let best = r*r, hit;
  for (let i=1; i<cuts.length; i++) {
    const lo = cuts[i-1], hi = cuts[i], mid = (lo+hi)/2;
    let slope = 0, curvature = 0;
    for (const k of axes) {
      const x = a[k]+mid*d[k];
      if (Math.abs(x) <= h[k]) continue;
      slope += d[k]*(a[k]-Math.sign(x)*h[k]);
      curvature += d[k]*d[k];
    }
    const t = curvature ? Math.max(lo,Math.min(hi,-slope/curvature)) : mid;
    const p = mix(a,b,t), q = vec();
    for (const k of axes) q[k] = Math.max(-h[k],Math.min(h[k],p[k]));
    const v = sub(p,q), dd = dot(v,v);
    if (dd > best) continue;
    if (dd < 1e-24) {
      // Already inside. Use the shallowest face translation for recovery.
      const normal = vec(); normal[face] = sign;
      const point = mix(a,b,tFace);
      for (const k of axes) point[k] = Math.max(-h[k],Math.min(h[k],point[k]));
      point[face] = sign*h[face];
      return { t:tFace, normal, point, distance:-depth };
    }
    best = dd;
    hit = { t, normal:unit(v), point:q, distance:Math.sqrt(dd) };
  }
  return hit;
}

function triangle([a,b,c]) {
  const corners = [a,b,c];
  const normal = unit(cross(sub(b,a),sub(c,a)));
  const edges = corners.map((p,i) => {
    const q = corners[(i+1)%3];
    return { p, q, inward:cross(normal,sub(q,p)) };
  });
  return { edges, a, normal, maxZ:Math.max(a.z,b.z,c.z),
    x0:Math.min(a.x,b.x,c.x), x1:Math.max(a.x,b.x,c.x),
    y0:Math.min(a.y,b.y,c.y), y1:Math.max(a.y,b.y,c.y) };
}

// Clip the orthogonal projection to the triangle. Signed plane distance is
// affine there. Outside the face the capsule may still touch an edge/vertex.
function faceContact(a,b,{ edges, normal, a:origin },r) {
  const da = dot(sub(a,origin),normal), db = dot(sub(b,origin),normal);
  if (Math.min(da,db) > r) return;
  let lo = 0, hi = 1, hit;
  for (const {p,inward} of edges) {
    const x = dot(sub(a,p),inward), y = dot(sub(b,p),inward);
    if (x < 0 && y < 0) { lo = 2; break; }
    if (x < 0) lo = Math.max(lo,x/(x-y));
    if (y < 0) hi = Math.min(hi,x/(x-y));
  }
  if (lo <= hi) {
    const t = da <= db ? lo : hi, distance = da+(db-da)*t;
    if (distance <= r) hit = { t, distance, normal };
    if (distance <= 0 || distance === Math.min(da,db)) return hit;
  }
  for (const {p,q} of edges) {
    const { t,delta,distance } = segmentPair(a,b,p,q);
    if (distance <= r && distance < (hit?.distance ?? Infinity) && delta.z >= 0)
      hit = { t, distance, normal:unit(delta,normal) };
  }
  return hit;
}

// Same SW-NE split and replacement triangles as terrain.surface.
export function terrainQuery(grid) {
  const {nx,ny,stepX,stepY,halfX,halfY} = geometry(grid), cells = new Map();
  const vertex = (i,j) => vec(i*stepX-halfX,j*stepY-halfY,grid.heights[j*nx+i]);
  function cell(i,j) {
    const k = j*nx+i;
    if (!cells.has(k)) {
      if (!validCell(grid,k)) throw RangeError('主索越界或覆盖无效地形');
      const a = vertex(i,j), b = vertex(i+1,j+1);
      const faces = grid.patches?.get(k) ?? [[a,vertex(i+1,j),b],[a,b,vertex(i,j+1)]];
      cells.set(k,faces.map(triangle));
    }
    return cells.get(k);
  }
  return function query(a,b,r) {
    const x0 = Math.min(a.x,b.x)-r, x1 = Math.max(a.x,b.x)+r;
    const y0 = Math.min(a.y,b.y)-r, y1 = Math.max(a.y,b.y)+r;
    if (!(x0>=-halfX && x1<=halfX && y0>=-halfY && y1<=halfY))
      throw RangeError('主索越界或覆盖无效地形');
    const z = Math.min(a.z,b.z)-r;
    let best;
    for (let j=Math.floor((y0+halfY)/stepY); j<Math.min(ny-1,(y1+halfY)/stepY); j++) {
      for (let i=Math.floor((x0+halfX)/stepX); i<Math.min(nx-1,(x1+halfX)/stepX); i++) {
        for (const face of cell(i,j)) {
          if (face.maxZ<z || face.x1<x0 || face.y1<y0 || face.x0>x1 || face.y0>y1) continue;
          const hit = faceContact(a,b,face,r);
          if (hit && (!best || hit.distance < best.distance)) best = hit;
        }
      }
    }
    return best;
  };
}
