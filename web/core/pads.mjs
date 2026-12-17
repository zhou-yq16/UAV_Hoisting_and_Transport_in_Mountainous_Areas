import {clipPolygon, surface, validCell} from './terrain.mjs';

const HALF=15, TRANSITION=15, OUTER=HALF+TRANSITION;
const EPS=1e-9;
const distance=(p,pad)=>Math.max(Math.abs(p.x-pad.x),Math.abs(p.y-pad.y));

// Cut convex pieces before changing any heights. In particular, no new face
// can bridge a ridge along the original SW–NE diagonal.
function split(polys,side) {
  const result=[];
  for(const poly of polys){
    if(poly.some(p=>side(p)>EPS) && poly.some(p=>side(p)<-EPS)){
      result.push(clipPolygon(poly,side,EPS),clipPolygon(poly,p=>-side(p),EPS));
    }else result.push(poly);
  }
  return result;
}

function refine(base,index,pads) {
  const {nx,ny,stepX,stepY,heights,light}=base;
  const vertex=i=>({x:(i%nx-(nx-1)/2)*stepX,y:(Math.floor(i/nx)-(ny-1)/2)*stepY,
    z:heights[i],light:light[i]});
  const sw=vertex(index),se=vertex(index+1),nw=vertex(index+nx),ne=vertex(index+nx+1);
  const original=[[sw,se,ne],[sw,ne,nw]];
  let exterior=original;
  const pieces=[];
  for(const pad of pads){
    // Clip each interior independently. Even disjoint sites may share a cell:
    // inserting B must not introduce new interpolation vertices inside A.
    let polys=original,remaining=exterior;
    exterior=[];
    for(const axis of ['x','y'])for(const sign of [-1,1]){
      const inside=p=>OUTER-sign*(p[axis]-pad[axis]);
      polys=polys.map(poly=>clipPolygon(poly,inside,EPS)).filter(poly=>poly.length>=3);
      for(const poly of remaining)exterior.push(clipPolygon(poly,p=>-inside(p),EPS));
      remaining=remaining.map(poly=>clipPolygon(poly,inside,EPS)).filter(poly=>poly.length>=3);
    }
    // Four strips per side of the transition. The two bisectors separate
    // the X and Y branches of square distance at the corners.
    for(const axis of ['x','y']){
      for(const sign of [-1,1])for(let k=0;k<4;k++){
        const cut=pad[axis]+sign*(HALF+k*TRANSITION/4);
        if(cut>sw[axis] && cut<ne[axis])polys=split(polys,p=>p[axis]-cut);
      }
    }
    for(const sign of [-1,1])polys=split(polys,p=>p.x-pad.x+sign*(p.y-pad.y));
    pieces.push(...polys);
  }
  function level(p){
    for(const pad of pads){
      const d=distance(p,pad);
      if(d>=OUTER-EPS)continue;
      const soil=d<=HALF+EPS?1:(OUTER-d)/TRANSITION;
      return {...p,z:soil===1?pad.z:p.z+soil*(pad.z-p.z),light:p.light+soil*(1-p.light),soil};
    }
    return {...p,soil:0};
  }
  const faces=[];
  for(const poly of [...pieces,...exterior]){
    const vertices=poly.map(level), a=vertices[0];
    for(let k=1;k+1<vertices.length;k++){
      const b=vertices[k],c=vertices[k+1];
      if((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)>1e-16)faces.push([a,b,c]);
    }
  }
  return faces;
}

/** Build a sparse task mesh on a prepared DEM. All positions and sizes are metres. */
export function buildTerrain(base,pads=[]) {
  if(!Array.isArray(pads))throw RangeError('平台列表无效');
  if(!pads.length)return base;
  const {nx,ny,halfX,halfY,stepX,stepY}=base;
  const sites=[], cells=new Map();
  for(const input of pads){
    const {id,x,y}=input??{};
    if(!['A','B'].includes(id)||sites.some(p=>p.id===id))throw RangeError('平台编号无效或重复');
    if(!Number.isFinite(x)||!Number.isFinite(y))throw RangeError(`平台 ${id} 坐标无效`);
    if(Math.abs(x)+OUTER>halfX||Math.abs(y)+OUTER>halfY)
      throw RangeError(`平台 ${id} 或过渡带越界，请扩大窗口或调整位置`);
    if(sites.some(p=>distance(input,p)<2*OUTER))throw RangeError('A、B 平台或过渡带重叠，请调整位置');
    const site={id,x,y,z:surface(base,x,y)?.z,size:2*HALF,transition:TRANSITION};
    const col=px=>Math.max(0,Math.min(nx-2,Math.floor(px/stepX+(nx-1)/2)));
    const row=py=>Math.max(0,Math.min(ny-2,Math.floor(py/stepY+(ny-1)/2)));
    for(let j=row(y-OUTER);j<=row(y+OUTER);j++)for(let i=col(x-OUTER);i<=col(x+OUTER);i++){
      const index=j*nx+i;
      if(!validCell(base,index)||!Number.isFinite(site.z))
        throw RangeError(`平台 ${id} 或过渡带覆盖无效地形，请调整位置`);
      if(!cells.has(index))cells.set(index,[]);
      cells.get(index).push(site);
    }
    sites.push(site);
  }
  const patches=new Map();
  for(const [i,local] of cells){
    local.sort((a,b)=>a.id<b.id?-1:1);
    patches.set(i,refine(base,i,local));
  }
  return {...base,pads:sites,patches};
}
