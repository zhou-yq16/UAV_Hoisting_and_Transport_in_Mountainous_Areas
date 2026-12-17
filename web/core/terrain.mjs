import { aircraftProfile, validateMassModel } from './aircraft.mjs';

// ENU grid, row zero at the south edge. Test fixtures use a single size and step.
export function geometry(g) {
  const nx=g.nx??g.n, ny=g.ny??g.n, stepX=g.stepX??g.step, stepY=g.stepY??g.step;
  return {nx,ny,stepX,stepY,halfX:(nx-1)*stepX/2,halfY:(ny-1)*stepY/2};
}

export function validCell({heights,mask,nx,n},a) {
  const c=a+(nx??n);
  return mask[a] && mask[a+1] && mask[c] && mask[c+1] &&
    Number.isFinite(heights[a]) && Number.isFinite(heights[a+1]) &&
    Number.isFinite(heights[c]) && Number.isFinite(heights[c+1]);
}

// Clip a convex polygon to distance >= 0. Intersections stay on the source
// plane, both when cutting the DEM and when testing a load footprint.
export function clipPolygon(poly,distance,epsilon=0) {
  const out=[];
  if(!poly.length)return out;
  let a=poly.at(-1), da=distance(a);
  if(Math.abs(da)<epsilon)da=0;
  for(const b of poly){
    let db=distance(b);
    if(Math.abs(db)<epsilon)db=0;
    if(da*db<0){
      const t=da/(da-db);
      out.push({x:a.x+t*(b.x-a.x),y:a.y+t*(b.y-a.y),
        z:a.z+t*(b.z-a.z),light:a.light+t*(b.light-a.light)});
    }
    if(db>=0)out.push(b);
    a=b;da=db;
  }
  return out;
}

function point(x,y,z,gx,gy) {
  const norm=Math.hypot(gx,gy,1);
  return {x,y,z,slope:Math.atan(Math.hypot(gx,gy))*180/Math.PI,
    normal:[-gx/norm,-gy/norm,1/norm]};
}

function onFace([a,b,c],x,y) {
  const ux=b.x-a.x,uy=b.y-a.y,vx=c.x-a.x,vy=c.y-a.y;
  const det=ux*vy-uy*vx, dx=x-a.x,dy=y-a.y;
  const u=(dx*vy-dy*vx)/det,v=(ux*dy-uy*dx)/det;
  if(u< -1e-9||v< -1e-9||u+v>1+1e-9)return null;
  const dz1=b.z-a.z,dz2=c.z-a.z;
  return point(x,y,a.z+u*dz1+v*dz2,(dz1*vy-dz2*uy)/det,(ux*dz2-vx*dz1)/det);
}

export function surface(grid,x,y) {
  const {nx,ny,stepX,stepY,halfX,halfY}=geometry(grid);
  if (!(Math.abs(x)<=halfX && Math.abs(y)<=halfY)) return null;
  const {heights:z}=grid;
  const u=x/stepX+(nx-1)/2, v=y/stepY+(ny-1)/2;
  const i=Math.max(0,Math.min(nx-2,Math.floor(u))), j=Math.max(0,Math.min(ny-2,Math.floor(v)));
  const a=j*nx+i;
  if(!validCell(grid,a))return null;
  const faces=grid.patches?.get(a);
  if(faces){
    for(const face of faces){
      const hit=onFace(face,x,y);
      if(hit){
        // At the crease choose the horizontal (inside) normal, even if the
        // half-open cell rule assigned the query to the adjoining strip.
        if(hit.slope && grid.pads.some(p=>Math.abs(Math.max(Math.abs(x-p.x),Math.abs(y-p.y))-p.size/2)<1e-9))
          return point(x,y,hit.z,0,0);
        return hit;
      }
    }
    return null;
  }
  return triangle(z,a,nx,u-i,v-j,x,y,stepX,stepY);
}

// The same SW–NE diagonal governs point queries, profile and contact heights.
function triangle(z,a,nx,u,v,x,y,stepX,stepY) {
  const b=a+1, c=a+nx, d=c+1;
  const du=u>=v ? z[b]-z[a] : z[d]-z[c], dv=u>=v ? z[d]-z[b] : z[c]-z[a];
  return point(x,y,z[a]+du*u+dv*v,du/stepX,dv/stepY);
}

// Clip each intersected cell to the footprint. Extrema lie at clipped corners
// or where its SW–NE diagonal crosses an edge, including on anisotropic grids.
export function support(grid,x,y,width=1,depth=1) {
  if (![width,depth].every(v=>Number.isFinite(v)&&v>0)) throw RangeError('无效底面');
  const {nx,ny,stepX,stepY,halfX,halfY}=geometry(grid);
  const l=x-width/2, r=x+width/2, b=y-depth/2, t=y+depth/2;
  const center=surface(grid,x,y);
  if (!center || !(l>=-halfX && r<=halfX && b>=-halfY && t<=halfY)) return null;
  const L=(l+halfX)/stepX, R=(r+halfX)/stepX, B=(b+halfY)/stepY, T=(t+halfY)/stepY;
  const {heights:z}=grid;
  let low=Infinity, high=-Infinity;
  for(let j=Math.floor(B);j<Math.min(ny-1,T);j++)for(let i=Math.floor(L);i<Math.min(nx-1,R);i++){
    const a=j*nx+i;
    if(!validCell(grid,a))return null;
    const faces=grid.patches?.get(a);
    if(faces){
      for(const face of faces){
        const [p,q,s]=face;
        if(Math.max(p.x,q.x,s.x)<l||Math.min(p.x,q.x,s.x)>r||
           Math.max(p.y,q.y,s.y)<b||Math.min(p.y,q.y,s.y)>t)continue;
        let poly=clipPolygon(face,p=>p.x-l);
        poly=clipPolygon(poly,p=>r-p.x);
        poly=clipPolygon(poly,p=>p.y-b);
        poly=clipPolygon(poly,p=>t-p.y);
        for(const p of poly){low=Math.min(low,p.z);high=Math.max(high,p.z);}
      }
      continue;
    }
    const u0=Math.max(0,L-i), u1=Math.min(1,R-i), v0=Math.max(0,B-j), v1=Math.min(1,T-j);
    function include(u,v) {
      const h=triangle(z,a,nx,u,v,0,0,stepX,stepY).z;
      low=Math.min(low,h); high=Math.max(high,h);
    }
    include(u0,v0);include(u1,v0);include(u0,v1);include(u1,v1);
    const start=Math.max(u0,v0),end=Math.min(u1,v1);
    if(start<=end){include(start,start);include(end,end);}
  }
  return Number.isFinite(high)?{bottom:high,gap:high-low,lift:high-center.z}:null;
}

export function profile(grid,y) {
  const {nx,ny,stepX,stepY,halfY}=geometry(grid);
  if(!(Math.abs(y)<=halfY))return [];
  const row=y/stepY+(ny-1)/2, j=Math.max(0,Math.min(ny-2,Math.floor(row))), v=(y-(j-(ny-1)/2)*stepY)/stepY;
  const {heights:z}=grid, samples=[];
  // Retain both endpoints of each valid run, even next to a masked cell.
  for(let i=0;i<nx-1;i++){
    const a=j*nx+i;
    if(!validCell(grid,a)){
      samples.push(null);continue;
    }
    const faces=grid.patches?.get(a);
    if(faces){
      const hits=[];
      for(const face of faces){
        for(let k=0;k<3;k++){
          const p=face[k],q=face[(k+1)%3];
          if(p.y===y)hits.push(onFace(face,p.x,y));
          if((p.y-y)*(q.y-y)<0)hits.push(onFace(face,p.x+(q.x-p.x)*(y-p.y)/(q.y-p.y),y));
        }
      }
      for(const p of hits.filter(Boolean).sort((p,q)=>p.x-q.x)){
        if(!samples.at(-1)||p.x-samples.at(-1).x>1e-8)samples.push(p);
      }
      continue;
    }
    const at=u=>triangle(z,a,nx,u,v,(i-(nx-1)/2)*stepX+u*stepX,y,stepX,stepY);
    if(!samples.at(-1))samples.push(at(0));
    if(v>0&&v<1)samples.push(at(v));
    samples.push(at(1));
  }
  return samples;
}

// Only add masses that are outside the chosen baseline. Explicit hook: 0 is valid.
const defaultAircraft = aircraftProfile();
export function checkMass(altitude, {cargo = 20, rope = 0.6, hook, extra = 0, aircraft = defaultAircraft} = {}) {
  validateMassModel(aircraft);
  if (hook === undefined) hook = aircraft.hookMass;
  if (![cargo,rope,hook,extra].every(v => Number.isFinite(v) && v >= 0) || !Number.isFinite(altitude))
    throw RangeError('无效质量或海拔');
  const total = aircraft.mass + cargo + rope + hook + extra;
  const table = aircraft.massLimits;
  let limit = null, interpolated = false;
  for (let i = 0; i < table.length; i++) {
    const [z, kg] = table[i];
    if (altitude === z) {
      limit = kg;
      break;
    }
    if (altitude < z) {
      if (i > 0) {
        const [prevZ, prevKg] = table[i-1];
        limit = prevKg + (kg - prevKg) * (altitude - prevZ) / (z - prevZ);
        interpolated = true;
      }
      break;
    }
  }
  return { total, limit, allowed: limit !== null && total <= limit + 1e-9, interpolated };
}
