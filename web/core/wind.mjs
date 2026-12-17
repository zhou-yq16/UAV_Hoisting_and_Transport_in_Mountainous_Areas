import { geometry, surface } from './terrain.mjs';

// 任务网格沿用碰撞面。解析合成面可直接传 (x,y) => z 或 {surface(x,y)}。
function terrain(grid) {
  const fn = typeof grid === 'function' ? grid : grid?.surface?.bind(grid);
  if (fn) return {
    halfX: grid.halfX ?? Infinity, halfY: grid.halfY ?? Infinity,
    height(x, y) {
      const p = fn(x, y);
      return typeof p === 'number' ? p : p?.z;
    },
  };
  const g = geometry(grid);
  if (![g.nx, g.ny].every(n => Number.isInteger(n) && n >= 2) ||
      ![g.stepX, g.stepY].every(d => Number.isFinite(d) && d > 0) ||
      grid.heights?.length !== g.nx * g.ny || grid.mask?.length !== g.nx * g.ny)
    throw RangeError('风场需要有效地形网格');
  return { ...g, height: (x, y) => surface(grid, x, y)?.z };
}

// DEM 上预计算平滑坡向与相对地形高度。边界或缺值旁改用单边差分。
function response(z, w, e, s, n, dx, dy, ux, uy) {
  const west = Number.isFinite(w), east = Number.isFinite(e);
  const south = Number.isFinite(s), north = Number.isFinite(n);
  const gx = ((east ? e : z) - (west ? w : z)) / (west && east ? 2 * dx : dx);
  const gy = ((north ? n : z) - (south ? s : z)) / (south && north ? 2 * dy : dy);
  const relief = (west && east ? (2 * z - w - e) / (4 * dx) : 0) +
                 (south && north ? (2 * z - s - n) / (4 * dy) : 0);
  const exposure = Math.tanh(2 * (ux * gx + uy * gy));
  return { along: 0.2 * (exposure + Math.tanh(4 * relief)),
    across: -0.25 * Math.tanh(2 * (ux * gy - uy * gx)), up: 0.5 * exposure };
}

function terrainFlow(grid, g, ux, uy) {
  const { nx, ny, stepX, stepY, height } = g;
  if (!nx) return (x, y, z) => response(z, height(x - 15, y), height(x + 15, y),
    height(x, y - 15), height(x, y + 15), 15, 15, ux, uy);

  const data = new Float64Array(nx * ny * 3);
  const at = k => grid.mask[k] ? grid.heights[k] : NaN;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, z = at(k);
    if (!Number.isFinite(z)) continue;
    const r = response(z, i ? at(k - 1) : NaN, i + 1 < nx ? at(k + 1) : NaN,
      j ? at(k - nx) : NaN, j + 1 < ny ? at(k + nx) : NaN, stepX, stepY, ux, uy);
    data[3 * k] = r.along;
    data[3 * k + 1] = r.across;
    data[3 * k + 2] = r.up;
  }
  // 在共享节点间双线性插值。直接用各三角面的法向会在棱线上产生风速跃变。
  function blend(k, u, v) {
    const b = k + 3 * nx;
    return (1 - v) * ((1 - u) * data[k] + u * data[k + 3]) +
      v * ((1 - u) * data[b] + u * data[b + 3]);
  }
  return (x, y) => {
    const col = x / stepX + (nx - 1) / 2, row = y / stepY + (ny - 1) / 2;
    const i = Math.max(0, Math.min(nx - 2, Math.floor(col)));
    const j = Math.max(0, Math.min(ny - 2, Math.floor(row)));
    const k = 3 * (j * nx + i), u = col - i, v = row - j;
    return { along: blend(k, u, v), across: blend(k + 1, u, v), up: blend(k + 2, u, v) };
  };
}

// 无状态整数混合，绘图、回放、物理子步可以任意顺序取样。
function fraction(key) {
  key = Math.imul(key ^ (key >>> 16), 0x7feb352d);
  key = Math.imul(key ^ (key >>> 15), 0x846ca68b);
  return ((key ^ (key >>> 16)) >>> 0) / 4294967296;
}

function density(z, temperatureC, seaLevelPressurePa) {
  const standardK = 288.15 - 0.0065 * z;
  const pressure = seaLevelPressurePa * (standardK / 288.15) ** (9.80665 / (287.05 * 0.0065));
  return pressure / (287.05 * (temperatureC === undefined ? standardK : temperatureC + 273.15));
}

/** ENU 世界位置（米），仿真秒，返回空气速度（m/s）与当地干空气密度（kg/m³）。 */
export function createWind(grid, config = {}) {
  const { windX = 0, windY = 0, gust = 0, seed = 1, shear = 0.2, terrainWind = true,
    temperatureC, seaLevelPressurePa = 101325 } = config;
  const speed = Math.hypot(windX, windY);
  if (![windX, windY, speed, gust, shear].every(Number.isFinite) || gust < 0 || gust > 1 ||
      shear < 0 || shear > 1 || !Number.isSafeInteger(seed) || typeof terrainWind !== 'boolean')
    throw RangeError('风速、扰动、切变、种子或地形风开关无效');
  if (!(Number.isFinite(seaLevelPressurePa) && seaLevelPressurePa > 0) ||
      (temperatureC !== undefined && !(Number.isFinite(temperatureC) && temperatureC > -273.15)))
    throw RangeError('海平面气压或当地气温无效');
  const g = terrain(grid);
  const flow = terrainWind && speed ? terrainFlow(grid, g, windX / speed, windY / speed) : null;
  const phase = i => 2 * Math.PI * fraction((seed | 0) + i * 0x9e3779b9);
  const a = phase(1), b = phase(2), c = phase(3);

  function sample({ x, y, z }, t = 0) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(t) ||
        z > 11000 || Math.abs(x) > g.halfX || Math.abs(y) > g.halfY)
      throw RangeError('风场采样位置或时间无效');
    const ground = g.height(x, y);
    if (!Number.isFinite(ground)) throw RangeError('风场采样覆盖无效地形');
    const rho = density(z, temperatureC, seaLevelPressurePa), h = z - ground;
    if (!speed || h <= 0) return { x: 0, y: 0, z: 0, rho };
    // 最低 1 m 线性接地，使 shear=0 时也连续。
    const scale = (Math.max(1, h) / 10) ** shear * Math.min(1, h);
    let along = scale, across = 0, up = 0;
    if (flow) {
      const local = flow(x, y, ground), fade = Math.exp(-h / 60);
      along += scale * fade * local.along;
      across += scale * fade * local.across;
      up += Math.min(1, scale) * fade * local.up;
    }
    if (gust) {
      const u = x - windX * t, v = y - windY * t;
      const p = Math.sin(0.047 * u + 0.029 * v + 0.051 * h + 0.37 * t + a);
      const q = Math.sin(0.093 * v - 0.061 * u + 0.083 * h - 0.71 * t + b);
      const r = Math.sin(0.143 * u + 0.117 * v - 0.159 * h + 1.13 * t + c);
      along += gust * scale * (0.25 * p + 0.12 * r);
      across += gust * scale * (0.23 * q - 0.1 * p);
      up += gust * scale * (0.1 * r + 0.05 * q);
    }
    return { x: windX * along - windY * across, y: windY * along + windX * across, z: speed * up, rho };
  }
  return { sample };
}
// 固定世界格点，镜头移动只改变筛选范围。树点略有抖动，候选范围相应外扩。
function visit(grid, center, radius, spacing, seed, layers, emit, dx = 0, dy = 0) {
  const g = terrain(grid), { x: cx, y: cy } = center;
  if (radius === undefined) radius = Number.isFinite(g.halfX + g.halfY) ? Infinity : 150;
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || typeof radius !== 'number' || !(radius >= 0) ||
      !(Number.isFinite(spacing) && spacing > 0) || (seed !== undefined && !Number.isSafeInteger(seed)))
    throw RangeError('点数据范围、间距或种子无效');
  const jitter = seed === undefined ? 0 : 0.35;
  const left = Math.ceil(Math.max(-g.halfX, cx - radius) / spacing - jitter - dx);
  const right = Math.floor(Math.min(g.halfX, cx + radius) / spacing + jitter - dx);
  const bottom = Math.ceil(Math.max(-g.halfY, cy - radius) / spacing - jitter - dy);
  const top = Math.floor(Math.min(g.halfY, cy + radius) / spacing + jitter - dy);
  if (left > right || bottom > top || !layers) return;
  if (![left, right, bottom, top].every(Number.isSafeInteger) ||
      (right - left + 1) * (top - bottom + 1) * layers > 250000)
    throw RangeError('点数据过密，请增大间距或缩小半径');
  for (let j = bottom; j <= top; j++) for (let i = left; i <= right; i++) {
    let x = (i + dx) * spacing || 0, y = (j + dy) * spacing || 0, key;
    if (jitter) {
      key = seed ^ Math.imul(i, 73856093) ^ Math.imul(j, 19349663);
      x += jitter * spacing * (2 * fraction(key + 1) - 1);
      y += jitter * spacing * (2 * fraction(key + 2) - 1);
    }
    if (Math.abs(x) > g.halfX || Math.abs(y) > g.halfY ||
        (x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
    const z = g.height(x, y);
    if (Number.isFinite(z)) emit(x, y, z, key);
  }
}

// Offset the world grid, never the projected arrow. Each layer samples its own ground.
export function windLayers(levels) {
  if (!Array.isArray(levels) || !levels.every(h => Number.isFinite(h) && h >= 0))
    throw RangeError('风箭头离地高度无效');
  return levels.map((level, i) => ({ level, dx: (i * .61803399) % 1, dy: (i * .41421356) % 1 }));
}

export function windVector(wind, t, {x, y, z, level}) {
  const { x: vx, y: vy, z: vz } = wind.sample({ x, y, z }, t);
  return { x, y, z, vx, vy, vz, speed: Math.hypot(vx, vy, vz), level };
}

/** 分层箭头，level 为离地米数，方向和速率均来自物理风场。 */
export function windArrows(grid, wind, t, { center = { x: 0, y: 0 }, radius = 150,
  spacing = 30, levels = [5, 15, 30], stagger = false } = {}) {
  const layers = windLayers(levels), result = [];
  if (stagger && layers.length > 1) {
    for (const {level, dx, dy} of layers) {
      visit(grid, center, radius, spacing, undefined, layers.length, (x, y, ground) => {
        result.push(windVector(wind, t, {x, y, z: ground + level, level}));
      }, dx, dy);
    }
  } else {
    visit(grid, center, radius, spacing, undefined, layers.length, (x, y, ground) => {
      for (const level of levels) result.push(windVector(wind, t, {x, y, z: ground + level, level}));
    });
  }
  return result;
}

/** 纯装饰，平台和过渡带内不放树。 */
export function treePoints(grid, { seed = 1, spacing = 45, center = { x: 0, y: 0 }, radius } = {}) {
  const result = [];
  visit(grid, center, radius, spacing, seed, 1, (x, y, z, key) => {
    if (grid.pads?.some(p => Math.max(Math.abs(x - p.x), Math.abs(y - p.y)) <=
        (p.size ?? 30) / 2 + (p.transition ?? 15))) return;
    result.push({ x, y, z, height: 4 + 8 * fraction(key + 3) });
  });
  return result;
}
