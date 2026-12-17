import { clipPolygon, geometry, support, surface } from './terrain.mjs';
import { vec, add, sub, rotate } from './rigid.mjs';

const CONTACT = 0.00015;
// Corner index bits select +x, +y, +z respectively. Viewed from outside,
// each quad is counterclockwise, so negative projected area faces down.
const faces = [[0,2,3,1],[4,5,7,6],[0,1,5,4],[2,6,7,3],[0,4,6,2],[1,3,7,5]];
const side = (a,b,p) => (b.x-a.x)*(p.y-a.y) - (b.y-a.y)*(p.x-a.x);

// Clip each downward face to the actual triangulation. On each intersection
// the vertical gap is affine, so its extrema occur among the clipped vertices.
function clippedPoints(grid, corners, bounds, visit) {
  const {nx,ny,halfX,halfY,stepX,stepY} = geometry(grid);
  const {left,right,south,north} = bounds;
  const lower = faces.map(ids => ids.map(i => corners[i])).filter(([a,b,c]) => side(a,b,c) < -1e-12);
  const point = (i,j) => vec(i*stepX-halfX,j*stepY-halfY,grid.heights[j*nx+i]);
  for (let j = Math.floor((south+halfY)/stepY); j < Math.min(ny-1,(north+halfY)/stepY); j++) {
    for (let i = Math.floor((left+halfX)/stepX); i < Math.min(nx-1,(right+halfX)/stepX); i++) {
      let triangles = grid.patches?.get(j*nx+i);
      if (!triangles) {
        const a = point(i,j), d = point(i+1,j+1);
        triangles = [[a,point(i+1,j),d],[a,d,point(i,j+1)]];
      }
      for (const [a,b,c] of triangles) {
        if (Math.max(a.x,b.x,c.x) < left || Math.min(a.x,b.x,c.x) > right ||
            Math.max(a.y,b.y,c.y) < south || Math.min(a.y,b.y,c.y) > north) continue;
        for (const face of lower) {
          let poly = clipPolygon(face,p => side(a,b,p),1e-10);
          poly = clipPolygon(poly,p => side(b,c,p),1e-10);
          poly = clipPolygon(poly,p => side(c,a,p),1e-10);
          for (const p of poly) visit(p);
        }
      }
    }
  }
}

export function createHull(grid, body, site, target) {
  const half = [site.width/2,site.depth/2,site.height/2];
  const pads = grid.pads?.filter(p => p.id === 'A' || p.id === 'B') ?? [];
  const points = Array.from({length:8}, (_,i) => body.point(vec(...half.map((h,k) => i & (1<<k) ? h : -h))));
  return function scan() {
    const corners = points.map(point => point.position());
    const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
    const left = Math.min(...xs), right = Math.max(...xs), south = Math.min(...ys), north = Math.max(...ys);
    const foot = support(grid,body.p.x,body.p.y,right-left,north-south);
    if (!foot) return null;
    let clearance = Infinity, inB = true, supported = true;
    const contacts = [];
    function visit(p, index) {
      const ground = surface(grid,p.x,p.y);
      if (!ground) { clearance = -Infinity; return; }
      const gap = p.z-ground.z;
      clearance = Math.min(clearance,gap);
      if (index < 4) {
        if (Math.max(Math.abs(p.x-target.x), Math.abs(p.y-target.y)) > 15 + 1e-9) inB = false;
        if (gap > 0.005) supported = false;
      }
      if (gap > CONTACT || contacts.some(c => Math.hypot(p.x-c.p.x,p.y-c.p.y,p.z-c.p.z) < 1e-6)) return;
      const [x,y,z,w] = body.q;
      const point = points[index] ?? body.point(rotate([-x,-y,-z,w],sub(p,body.p)));
      contacts.push({ point, p, gap, normal: vec(...ground.normal) });
    }
    corners.forEach(visit);
    if (foot.gap > 1e-9) clippedPoints(grid,corners,{left,right,south,north},visit);
    if (!Number.isFinite(clearance)) return null;
    const grounded = contacts.length > 0;
    const preparedPad = grounded ? pads.find(pad => {
      const halfSize = (pad.size ?? 30)/2 + 1e-9;
      return left >= pad.x-halfSize && right <= pad.x+halfSize &&
        south >= pad.y-halfSize && north <= pad.y+halfSize;
    })?.id : undefined;
    return { contacts: contacts.filter(c => c.gap <= Math.min(0,clearance)+CONTACT),
      inB, supported, clearance, grounded, preparedPad };
  };
}

export function landingDamage(hull, wasGrounded) {
  if (!hull?.grounded) return null;
  const impactSpeed = wasGrounded ? 0 : Math.max(0,...hull.contacts.map(c => {
    const v=c.point.velocity();
    return Math.hypot(v.x,v.y,v.z);
  }));
  const penetration = Math.max(0,-hull.clearance);
  const horizontalSpeed = wasGrounded ? 0 : Math.max(0,...hull.contacts.map(c => {
    const v=c.point.velocity();
    return Math.hypot(v.x,v.y);
  }));
  const downwardSpeed = wasGrounded ? 0 : Math.max(0,...hull.contacts.map(c => -c.point.velocity().z));
  const damaged = penetration > 0.02 || horizontalSpeed > 0.75 || downwardSpeed > 1.25;
  return damaged ? {speed:impactSpeed,penetration,horizontalSpeed,downwardSpeed} : null;
}

export function land(body, hull, wasGrounded, {allowDamage=false} = {}) {
  if (!hull) return '载荷越界或覆盖无效地形';
  if (!hull.grounded) return '';
  if (!allowDamage && landingDamage(hull,wasGrounded))
    return '载荷与地形碰撞，接地速度或侵入深度超限';
  // Resolve floor penetration for every contact. The caller records hard
  // contact on prepared pads as possible cargo damage without stopping the task.
  if (hull.clearance < 0) {
    body.p = add(body.p,vec(0,0,-hull.clearance));
    hull.clearance = 0;
  }
  return '';
}
