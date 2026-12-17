import { checkMass, surface, support } from './terrain.mjs';
import { attachRope, inspectSite, projectLine } from './rigging.mjs';
import { windSpeed } from './physics.mjs';

const HZ = 120, DT = 1 / HZ, EPS = 1e-9;
const zero = () => ({ x: 0, y: 0, z: 0 });
const norm = v => Math.hypot(v.x, v.y, v.z);
const advance = (p, v) => ({ x: p.x + v.x * DT, y: p.y + v.y * DT, z: p.z + v.z * DT });
const axis = v => Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;

function command(v, input, grounded) {
  const x = axis(input.east), y = axis(input.north), up = axis(input.up);
  const scale = 5 / Math.max(1, Math.hypot(x, y));
  const dx = x * scale - v.x, dy = y * scale - v.y;
  const f = Math.min(1, 2.5 * DT / Math.hypot(dx, dy));
  const dz = up * (up > 0 ? 2 : 1) - v.z;
  // 地面锁住横移，避免用主索拖货。空中按合成水平加速度限幅。
  return { x: grounded ? 0 : v.x + f * dx, y: grounded ? 0 : v.y + f * dy,
    z: v.z + Math.max(-2 * DT, Math.min(2 * DT, dz)) };
}

function limitError(grid, z, cargo) {
  const { allowed, limit } = checkMass(grid.source === 'synthetic' ? 0 : z, { cargo });
  if (limit === null) return '海拔超出 0–4500 m 范围';
  return allowed ? '' : '总质量超过当前海拔限值';
}

function airframeError(grid, p) {
  const foot = support(grid, p.x, p.y, 2, 2);
  if (!foot) return '机体越界或覆盖无效地形';
  return p.z <= foot.bottom ? '机体与地形碰撞' : '';
}

// 用短段包围盒保守检查主索，斜索越过地形凸点时不能只查两个端点。
function lineError(grid, a, b) {
  const n = Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / 0.5);
  if (!n) return ''; // 竖直且上端更高，已由底面检查覆盖。
  const dx = (a.x - b.x) / n, dy = (a.y - b.y) / n, dz = (a.z - b.z) / n;
  for (let i = 0; i < n; i++) {
    const foot = support(grid, b.x + (i + 0.5) * dx, b.y + (i + 0.5) * dy,
      Math.max(0.01, Math.abs(dx)), Math.max(0.01, Math.abs(dy)));
    if (!foot) return '主索越界或覆盖无效地形';
    if (b.z + i * dz <= foot.bottom) return '主索与地形碰撞';
  }
  return '';
}

/** ENU 米制。调用方持有只读任务地形，每次 step 消费一个物理步。 */
export function createFlight(grid, config = {}) {
  const { kind = 'box', mass = 20, length = 6, windX = 0, windY = 0 } = config;
  if (!(mass > 0 && Number.isFinite(mass) && Number.isFinite(1 / mass)))
    throw RangeError('载荷质量必须为有限正数');
  if (!Number.isFinite(length) || length < 2 || length > 30) throw RangeError('主索长度须在 2–30 m');
  if (![windX, windY].every(Number.isFinite) || Math.hypot(windX, windY) > 12)
    throw RangeError('水平参考风速须在 0–12 m/s');

  function pad(id) {
    const p = grid?.pads?.find(p => p?.id === id);
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) throw RangeError(`缺少有效平台 ${id}`);
    const site = inspectSite(grid, p.x, p.y, kind);
    if (!site.allowed) throw RangeError(`平台 ${id}：${site.reason}`);
    if (Math.abs(site.bottom - p.z) > 1e-6) throw RangeError(`平台 ${id} 高程与地形不符`);
    const anchor = { ...site.hook, z: site.hook.z + length };
    const reason = limitError(grid, p.z, mass) || limitError(grid, anchor.z, mass) || airframeError(grid, anchor);
    if (reason) throw RangeError(`平台 ${id}：${reason}`);
    return { site, anchor };
  }
  const { site, anchor } = pad('A'), target = pad('B').site.center;
  if (Math.max(Math.abs(anchor.x - target.x), Math.abs(anchor.y - target.y)) < 30)
    throw RangeError('A、B 平台重叠');
  const { width, depth, height, maxGap } = site;
  const hookHeight = site.hook.z - site.bottom;
  const line = attachRope(site, anchor, length);
  let drone = line.a, hook = line.b, velocity = zero(), loadV = zero();
  let tick = 0, yaw = 0, tension = 0, clearance = 0, agl = drone.z - surface(grid, drone.x, drone.y).z;
  let grounded = true, done = false, error = '', notice = '', noticeUntil = 0;

  function inB() {
    return Math.abs(hook.x - target.x) + width / 2 <= 15 + EPS &&
      Math.abs(hook.y - target.y) + depth / 2 <= 15 + EPS;
  }
  function phase() {
    if (error) return '任务失败';
    if (done) return '交付完成';
    if (grounded) return inB() ? '落地待脱钩' : '接地待起吊';
    if (velocity.z > 0.05) return '起吊上升';
    if (velocity.z < -0.05) return '下降放货';
    return norm(velocity) > 0.05 ? '吊运' : '悬停';
  }
  function snapshot() {
    const horizontal = Math.hypot(drone.x - hook.x, drone.y - hook.y), dz = drone.z - hook.z;
    const slack = Math.max(0, length - Math.hypot(horizontal, dz));
    const taut = !done && slack <= EPS;
    return { time: tick / HZ, drone: { ...drone }, hook: { ...hook },
      cargo: { ...hook, z: hook.z - hookHeight + height / 2 }, yaw, phase: phase(),
      droneVelocity: { ...velocity }, hookVelocity: { ...loadV },
      attached: !done, grounded, tension: done ? null : tension,
      swing: taut ? Math.atan2(horizontal, dz) * 180 / Math.PI : null,
      clearance, agl, speed: norm(velocity), done, error, notice, taut, slack: done ? null : slack, inB: inB() };
  }

  // 地面静摩擦保持钩点，绳长用尽才起吊。空中采用半隐式 Euler 预测。
  function predict(a, v) {
    if (grounded && Math.hypot(a.x - hook.x, a.y - hook.y, a.z - hook.z) <= length + EPS)
      return { b: hook, tension: 0 };
    const groundZ = surface(grid, hook.x, hook.y).z;
    const factor = windSpeed({ z: hook.z - hookHeight + height / 2, groundZ, referenceSpeed: 1 });
    const drag = 4 / (mass + 5);
    const horizontal = (u, anchorV, wind) => u + DT * (0.9 * (anchorV - u) + drag * (wind * factor - u));
    const free = advance(hook, {
      x: horizontal(loadV.x, v.x, windX), y: horizontal(loadV.y, v.y, windY), z: loadV.z - 9.81 * DT,
    });
    return projectLine({ a, b: free, length, invA: 0, invB: 1 / mass, dt: DT });
  }

  // 先验证候选状态，失败保留上一个无穿透姿态，时间记录首次失败步。
  function integrate(input) {
    const v = command(velocity, input, grounded), a = advance(drone, v);
    const problem = limitError(grid, a.z, mass) || airframeError(grid, a);
    if (problem) return problem;
    const projected = predict(a, v), b = projected.b;
    if (a.z - b.z <= 0.5) return '机体与吊钩间距不足';
    const foot = support(grid, b.x, b.y, width, depth);
    if (!foot) return '载荷底面越界或覆盖无效地形';
    const gap = b.z - hookHeight - foot.bottom;
    const u = { x: (b.x - hook.x) * HZ, y: (b.y - hook.y) * HZ, z: (b.z - hook.z) * HZ };
    const landed = gap <= EPS;
    if (landed && (foot.gap > maxGap + EPS || Math.hypot(u.x, u.y) > 0.75 || Math.abs(u.z) > 1.25))
      return '载荷与地形碰撞，底面高差或接地速度超限';
    const nextHook = landed ? { ...b, z: foot.bottom + hookHeight } : b;
    const obstacle = lineError(grid, a, nextHook);
    if (obstacle) return obstacle;

    drone = a;
    velocity = v;
    hook = nextHook;
    loadV = landed ? zero() : u;
    grounded = landed;
    tension = landed ? 0 : projected.tension;
    yaw += axis(input.yaw) * Math.PI / 2 * DT;
    clearance = Math.max(0, gap);
    agl = a.z - surface(grid, a.x, a.y).z;
    return '';
  }

  function step(input = {}) {
    if (error || done) return snapshot();
    tick++;
    error = integrate(input);
    if (error || tick >= noticeUntil) notice = '';
    if (!error && input.release === true) {
      if (!grounded || !inB()) notice = '请将载荷整底面放在 B 平台内再脱钩';
      else if (norm(velocity) > 0.15) notice = '请先松杆停稳再脱钩';
      else done = true;
      // 提示覆盖多步合并的显示帧，脱钩请求本身只消费一次。
      if (done) notice = '';
      else noticeUntil = tick + HZ / 4;
    }
    return snapshot();
  }
  return { step, snapshot };
}
