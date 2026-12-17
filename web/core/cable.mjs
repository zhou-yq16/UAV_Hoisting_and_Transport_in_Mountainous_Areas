import { createCableContact, emptyContact } from './cable-contact.mjs';

// 柔性索离散模型。世界 ENU 坐标，SI 单位。
const axes = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];
const h = Math.SQRT1_2;
const bisectors = [{ x: h, y: h, z: 0 }, { x: h, y: 0, z: h }, { x: 0, y: h, z: h }];

function check(value, name, allowZero = false) {
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0))
    throw new RangeError(`吊索 ${name} 超出范围`);
  return value;
}

function xyz(a, i) {
  return { x: a[i], y: a[i + 1], z: a[i + 2] };
}

function put(a, i, v) {
  if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z))
    throw new RangeError('吊索端点向量无效');
  a[i] = v.x;
  a[i + 1] = v.y;
  a[i + 2] = v.z;
}

// 由单位方向的二次型还原挂点的对称逆质量 W，列存 B = dt·chol(W)。
// 固定端的 B 为零，允许偏心挂点的非对角响应。
function endpointBasis(port, B, i, dt) {
  const xx = check(port.invMass(axes[0]), 'invMass', true);
  const yy = check(port.invMass(axes[1]), 'invMass', true);
  const zz = check(port.invMass(axes[2]), 'invMass', true);
  const xy = check(port.invMass(bisectors[0]), 'invMass', true) - (xx + yy) / 2;
  const xz = check(port.invMass(bisectors[1]), 'invMass', true) - (xx + zz) / 2;
  const yz = check(port.invMass(bisectors[2]), 'invMass', true) - (yy + zz) / 2;
  const a = Math.sqrt(xx);
  const b = a ? xy / a : 0, c = a ? xz / a : 0;
  const d = Math.sqrt(Math.max(0, yy - b * b));
  const e = d ? (yz - b * c) / d : 0;
  B[i] = dt * a;
  B[i + 1] = dt * b;
  B[i + 2] = dt * c;
  B[i + 4] = dt * d;
  B[i + 5] = dt * e;
  B[i + 8] = dt * Math.sqrt(Math.max(0, zz - c * c - e * e));
}

// 相邻节点的 6 个自由度构成一个块。下三角按行存储，半带宽为 5。
// 第 i 行第 j 列的存储下标为 6*i + (i-j)，对角元在每行开头。
function solveCholesky(A, rhs) {
  const size = rhs.length;
  for (let i = 0; i < size; i++) {
    const start = Math.max(0, i - 5);
    for (let j = start; j <= i; j++) {
      let value = A[7 * i - j];
      for (let k = start; k < j; k++) value -= A[7 * i - k] * A[7 * j - k];
      if (j === i) {
        A[6 * i] = Math.sqrt(value);
        rhs[i] /= A[6 * i];
      } else {
        const factor = value / A[6 * j];
        A[7 * i - j] = factor;
        rhs[i] -= factor * rhs[j];
      }
    }
  }
  for (let i = size - 1; i >= 0; i--) {
    for (let j = i + 1; j < Math.min(size, i + 6); j++) rhs[i] -= A[7 * j - i] * rhs[j];
    rhs[i] /= A[6 * i];
  }
}

/** 两端由不同刚体或固定支座提供。step 在刚体更新外力速度后、积分位姿前调用一次。 */
export function createCable(top, bottom, {
  length, segments = 8, EA = 100000, damping = 100, linearDensity = 0.05,
  diameter = 0.008, Cd = 1.2, gravity = 9.81, contact, initialNodes,
} = {}) {
  if (!Number.isSafeInteger(segments) || segments < 2) throw new RangeError('吊索 segments 须为至少 2 的整数');
  check(length, 'length');
  check(EA, 'EA');
  check(linearDensity, 'linearDensity');
  for (const [name, value] of Object.entries({ damping, diameter, Cd, gravity })) check(value, name, true);
  const n = segments, end = 3 * n, size = end + 3;
  const mass = linearDensity * length, nodeMass = check(mass / (n - 1), '节点质量');
  const rest = length / n, c = damping * n;
  const p = new Float64Array(size), v = new Float64Array(size), drag = new Float64Array(size);
  const free = new Float64Array(end), threshold = new Float64Array(n), stiffness = new Float64Array(n);
  const predicted = new Float64Array(size);
  const B = new Float64Array(3 * size), A = new Float64Array(6 * size);
  const u = new Float64Array(size), delta = new Float64Array(size), shift = new Float64Array(size);
  const force = new Float64Array(end), tensions = new Float64Array(n);
  const radial = new Float64Array(6);
  let cut = -1;

  function readEnds() {
    put(p, 0, top.position());
    put(p, end, bottom.position());
    put(v, 0, top.velocity());
    put(v, end, bottom.velocity());
  }
  readEnds();
  if (initialNodes !== undefined && (!Array.isArray(initialNodes) || initialNodes.length !== n+1 ||
      initialNodes.some(q => !q || ![q.x,q.y,q.z].every(Number.isFinite))))
    throw new RangeError('吊索初始节点无效');
  for (let i = 1; i < n; i++) {
    for (let j = 0; j < 3; j++) {
      p[3 * i + j] = initialNodes ? initialNodes[i]['xyz'[j]]
        : p[j] + (p[end + j] - p[j]) * (i / n);
      v[3 * i + j] = v[j] + (v[end + j] - v[j]) * (i / n);
    }
  }

  const rests = new Float64Array(n).fill(rest);
  if (initialNodes) {
    const spans = rests.map((_,i)=>{
      const a=initialNodes[i], b=initialNodes[i+1];
      return Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z);
    });
    const total = spans.reduce((sum,value)=>sum+value,0);
    if(total>length+1e-6)throw RangeError('主索长度不足以铺设初始路线');
    const extra = Math.max(0,length-total)/n;
    rests.set(spans.map(s=>check(s+extra,'初始段长')));
  }

  // 先按旧位形与速度采样，再统一更新，避免沿索顺序偏置。
  function predict(dt, wind, t) {
    drag.fill(0);
    for (let i = 0; i < end; i += 3) {
      if (i / 3 === cut) continue;
      const x = p[i + 3] - p[i], y = p[i + 4] - p[i + 1], z = p[i + 5] - p[i + 2];
      const d = Math.sqrt(x * x + y * y + z * z);
      const segment = i / 3, original = rests[segment];
      const dashpot = c*rest/(original*dt);
      stiffness[segment] = check(EA/original + dashpot,'步内刚度');
      threshold[segment] = original + dashpot/stiffness[segment]*Math.max(0,d-original);
      if (!wind || !Cd || !diameter || !d) continue;
      const air = wind.sample({ x: p[i] + x / 2, y: p[i + 1] + y / 2, z: p[i + 2] + z / 2 }, t);
      const wx = air.x - (v[i] + v[i + 3]) / 2;
      const wy = air.y - (v[i + 1] + v[i + 4]) / 2;
      const wz = air.z - (v[i + 2] + v[i + 5]) / 2;
      const along = (wx * x + wy * y + wz * z) / (d * d);
      const rx = wx - along * x, ry = wy - along * y, rz = wz - along * z;
      const scale = 0.25 * check(air.rho, 'rho', true) * Cd * diameter * d * Math.hypot(rx, ry, rz);
      if (!Number.isFinite(scale)) throw new RangeError('吊索相对风无效');
      // 段两端各一半。挂点本身无索质量，其份额一并归到最近的内部节点。
      for (let side = i; side <= i + 3; side += 3) {
        const j = Math.max(3, Math.min(end - 3, side));
        drag[j] += scale * rx;
        drag[j + 1] += scale * ry;
        drag[j + 2] += scale * rz;
      }
    }
    endpointBasis(top, B, 0, dt);
    endpointBasis(bottom, B, 3 * end, dt);
    predicted.set(v);
    const basis = dt / Math.sqrt(nodeMass);
    for (let i = 3; i < end; i++) {
      B[3 * i + i % 3] = basis;
      predicted[i] += dt * (drag[i] / nodeMass - (i % 3 === 2 ? gravity : 0));
    }
    for (let i = 0; i < end; i++) free[i] = p[i + 3] - p[i] + dt * (predicted[i + 3] - predicted[i]);
  }

  // 后向 Euler 的凸增量势。u 为质量归一化的速度修正，位移修正为 B·u。
  // 线搜索只计算势能。正式迭代同时组装负梯度和正定切线矩阵。
  function evaluate(alpha, assemble) {
    if (assemble) A.fill(0);
    shift.fill(0);
    let energy = 0;
    for (let i = 0; i < size; i++) {
      const value = assemble ? u[i] : u[i] + alpha * delta[i];
      energy += value * value / 2;
      const base = i - i % 3;
      for (let j = 0; j < 3; j++) shift[base + j] += B[3 * i + j] * value;
      if (assemble) {
        delta[i] = -value;
        A[6 * i] = 1;
      }
    }
    for (let i = 0; i < end; i += 3) {
      if (i / 3 === cut) continue;
      const x = free[i] + shift[i + 3] - shift[i];
      const y = free[i + 1] + shift[i + 4] - shift[i + 1];
      const z = free[i + 2] + shift[i + 5] - shift[i + 2];
      const d = Math.sqrt(x * x + y * y + z * z);
      const extension = Math.max(0, d - threshold[i / 3]);
      const axial = stiffness[i / 3];
      const tension = axial * extension;
      energy += tension * extension / 2;
      if (!assemble) continue;
      tensions[i / 3] = tension;
      const transverse = tension ? tension / d : 0;
      force[i] = transverse * x;
      force[i + 1] = transverse * y;
      force[i + 2] = transverse * z;
      // 在恰好拉直的折点取受拉侧切线，使张力能在一次线性求解中传遍全索。
      if (!tension && (!d || d < threshold[i / 3] - 16 * Number.EPSILON * length)) continue;
      // H = (T/d) I + (K - T/d) nnᵀ。保留横向项以稳定张紧时的短波。
      for (let a = i; a < i + 6; a++) {
        const j = 3 * a, sign = a < i + 3 ? -1 : 1;
        const dot = sign * (x * B[j] + y * B[j + 1] + z * B[j + 2]) / d;
        radial[a - i] = dot;
        delta[a] -= tension * dot;
        for (let b = i; b <= a; b++) {
          const l = 3 * b;
          const product = B[j] * B[l] + B[j + 1] * B[l + 1] + B[j + 2] * B[l + 2];
          A[7 * a - b] += transverse * sign * (b < i + 3 ? -1 : 1) * product
            + (axial - transverse) * dot * radial[b - i];
        }
      }
    }
    return energy;
  }

  function solve() {
    const largestStiffness = Math.max(...stiffness);
    u.fill(0);
    for (let iteration = 0; iteration < 40 + n; iteration++) {
      const energy = evaluate(0, true);
      let residual = 0;
      for (let i = 0; i < size; i++) residual = Math.max(residual, Math.abs(delta[i]));
      if (residual < 1e-9 * (1 + Math.sqrt(energy))) return;
      solveCholesky(A, delta);
      let alpha = 1;
      // 伸长由两段相近的长度相减得到，势能舍入误差还随张力与原长增长。
      const tolerance = 32 * Number.EPSILON * (1 + energy + length * Math.sqrt(2 * largestStiffness * energy / n));
      while (alpha > 1e-8 && evaluate(alpha, false) > energy + tolerance) alpha /= 2;
      for (let i = 0; i < size; i++) u[i] += alpha * delta[i];
    }
    throw new RangeError('吊索隐式求解未收敛');
  }

  const advance = contact && createCableContact(contact, { top, bottom, rest, rests, nodeMass, diameter, p, v, initialNodes });
  const cable = {
    contactState: emptyContact(),
    sever(i) {
      if (cut !== -1 || !Number.isInteger(i) || i < 0 || i >= n) return;
      cut = i;
      tensions[i] = 0;
      force.fill(0,3*i,3*i+3);
    },
    mass, tensions, topTension: 0, bottomTension: 0, peakTopTension: 0, peakBottomTension: 0,
    nodes() {
      const points = [{ ...top.position() }];
      for (let i = 3; i < end; i += 3) points.push(xyz(p, i));
      points.push({ ...bottom.position() });
      return points;
    },
    step(dt, wind, t = 0) {
      check(dt, 'dt');
      if (!Number.isFinite(t)) throw new RangeError('吊索采样时间无效');
      readEnds();
      predict(dt, wind, t);
      solve();
      for (let i = 3; i < end; i++) {
        v[i] = predicted[i] + dt * (force[i] - force[i - 3]) / nodeMass;
        if (!advance) p[i] += dt * v[i];
      }
      const last = end - 3;
      top.impulse({ x: dt * force[0], y: dt * force[1], z: dt * force[2] });
      bottom.impulse({ x: -dt * force[last], y: -dt * force[last + 1], z: -dt * force[last + 2] });
      if (advance) cable.contactState = advance(dt,cut);
      cable.topTension = tensions[0];
      cable.bottomTension = tensions[n - 1];
      cable.peakTopTension = Math.max(cable.peakTopTension, cable.topTension);
      cable.peakBottomTension = Math.max(cable.peakBottomTension, cable.bottomTension);
      return cable;
    },
  };
  return cable;
}
