import { projectRope } from './physics.mjs';
import { surface, support } from './terrain.mjs';

// 水平放置，width 沿东，depth 沿北。单位 m，均为局部试验参数。
const loads = {
  box: { width: 1, depth: 1, height: 1, maxGap: 0.05, eyeX: [0], rise: 0 },
  beam: { width: 4, depth: 0.4, height: 0.4, maxGap: 0.04, eyeX: [-1.2, 1.2], rise: 0.9 },
};
const EPS = 1e-9;

/** 当前点是底面中心。拒绝时不生成可供挂接的初态。 */
export function inspectSite(grid, x, y, kind) {
  const invalid = reason => ({ allowed: false, reason, bottom: null, gap: null, lift: null });
  if (kind !== 'box' && kind !== 'beam') return invalid('未知载荷类型');
  if (![x, y].every(Number.isFinite)) return invalid('作业点坐标无效');
  if (!grid?.heights || !grid.mask)
    return invalid('地形数据无效');
  if (!Number.isFinite(surface(grid, x, y)?.z)) return invalid('中心点越界或高程无效');

  const { width, depth, height, maxGap, eyeX, rise } = loads[kind];
  const foot = support(grid, x, y, width, depth);
  if (!foot || ![foot.bottom, foot.gap, foot.lift].every(Number.isFinite))
    return invalid('底面越界或覆盖无效地形');

  const site = { kind, width, depth, height, maxGap, ...foot };
  if (foot.gap > maxGap + EPS)
    return { ...site, allowed: false, reason: `底面最大间隙超过 ${maxGap * 100} cm` };

  const top = foot.bottom + height;
  return {
    ...site, allowed: true, reason: '底面间隙在示例限值内',
    center: { x, y, z: foot.bottom + height / 2 },
    eyes: eyeX.map(dx => ({ x: x + dx, y, z: top })),
    hook: { x, y, z: top + rise },
  };
}

function separation(a, b) {
  if (![a?.x, a?.y, a?.z, b?.x, b?.y, b?.z].every(Number.isFinite))
    throw new RangeError('主索端点坐标无效');
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const distance = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(distance)) throw new RangeError('主索端距无效');
  return { dx, dy, dz, distance };
}

function lineState(length, distance) {
  const slack = length - distance;
  return slack > EPS ? { state: 'slack', slack } : { state: 'taut', slack: 0 };
}

/** 初始挂接只检查可达性，不移动载荷，也不把绳长不足投影成合法初态。 */
export function attachRope(site, anchor, length) {
  if (!site?.allowed) throw new RangeError(site?.reason || '作业面未通过检查');
  if (!Number.isFinite(length) || length <= 0) throw new RangeError('主索长度必须为有限正数');
  const { distance } = separation(anchor, site.hook);
  if (anchor.z <= site.hook.z) throw new RangeError('上端须高于挂钩');
  if (distance > length + EPS) throw new RangeError('主索长度不足');
  return { a: { ...anchor }, b: { ...site.hook }, length, ...lineState(length, distance),
    lambda: 0, tension: 0 };
}

/** 三维质点端点的一轮位置投影。lambda 仅在本子步内传递。 */
export function projectLine({ a, b, length, invA, invB, dt, lambda = 0 }) {
  const { dx, dy, dz, distance } = separation(a, b);
  if (![invA, invB, lambda].every(Number.isFinite) || lambda < 0)
    throw new RangeError('逆质量或乘子无效');
  // 在沿索轴的一维坐标上求增量，再映回 ENU。重合时没有索轴，释放乘子。
  const p = projectRope({ a: 0, b: distance, length, invA, invB, dt,
    lambda: distance === 0 ? 0 : lambda });
  const shift = (point, offset) => {
    const scale = distance === 0 ? 0 : offset / distance;
    return { x: point.x + dx * scale, y: point.y + dy * scale, z: point.z + dz * scale };
  };
  return { a: shift(a, p.a), b: shift(b, p.b - distance), length,
    ...lineState(length, p.b - p.a), lambda: p.lambda, tension: p.tension };
}
