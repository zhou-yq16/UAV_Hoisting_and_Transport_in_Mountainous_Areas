import test from 'node:test';
import assert from 'node:assert/strict';
import { createCable } from '../web/core/cable.mjs';

const G = 9.81;
const axes = ['x', 'y', 'z'];
const vec = (x = 0, y = 0, z = 0) => ({ x, y, z });
const norm = p => Math.hypot(p.x, p.y, p.z);
const sub = (p, q) => vec(p.x - q.x, p.y - q.y, p.z - q.z);
const dot = (p, q) => p.x * q.x + p.y * q.y + p.z * q.z;

function near(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${label} 实测 ${actual}，预期 ${expected} ± ${tolerance}`);
}

// 固定端也记录所受冲量。返回原对象以检验内核没有越权移动挂点。
function point(p, mass = Infinity, v = vec()) {
  return {
    p, v, j: vec(), calls: 0,
    position: () => p, velocity: () => v, invMass: () => 1 / mass,
    impulse(j) {
      this.j = j;
      this.calls++;
      for (const a of axes) v[a] += j[a] / mass;
    },
    drift(dt) { for (const a of axes) p[a] += v[a] * dt; },
  };
}

function suspended({ length = 3, slack = 0, angle = 0, altitude = 0, ...options } = {}) {
  const top = point(vec(0, 0, altitude + length));
  const bottom = point(vec((length - slack) * Math.sin(angle), 0,
    altitude + length - (length - slack) * Math.cos(angle)), 20);
  const cable = createCable(top, bottom, { length, ...options });
  function advance(dt) {
    bottom.v.z -= G * dt;
    cable.step(dt);
    bottom.drift(dt);
  }
  return { top, bottom, cable, advance };
}

test('静载伸长、各段张力和两端张力差符合索自重解析解', () => {
  for (const segments of [2, 8, 16]) for (const hz of [120, 480]) {
    const { cable, bottom, advance } = suspended({ segments, altitude: 3000 });
    const label = `${segments} 段 ${hz} Hz`;
    for (let i = 0; i < 8 * hz; i++) advance(1 / hz);
    near(cable.mass, 0.15, 1e-12, label);
    near(3000 - bottom.p.z, 3 * G * (20 + 0.15 / 2) / 100000, 1e-8, label);
    near(cable.topTension - cable.bottomTension, G * 0.15, 1e-6, label);
    near(cable.bottomTension, G * 20, 1e-6, label);
    const nodes = cable.nodes();
    assert.equal(nodes.length, segments + 1);
    assert.equal(cable.tensions.length, segments);
    for (let i = 0; i < segments; i++) {
      const expected = G * (20 + 0.15 * (1 - i / (segments - 1)));
      near(cable.tensions[i], expected, 1e-6, `${label} 第 ${i + 1} 段`);
      near(nodes[i].z - nodes[i + 1].z, 3 / segments * (1 + expected / 100000), 1e-9, label);
    }
  }
});

test('松绳、端点重合及未耗尽余长的快速分离均无作用力', () => {
  for (const gap of [0, 1, 2.9]) {
    const top = point(vec(0, 0, gap)), bottom = point(vec());
    const cable = createCable(top, bottom, { length: 3, gravity: 0, damping: 1000 });
    bottom.v.z = -1;
    cable.step(1 / 480);
    assert.ok(cable.tensions.every(tension => tension === 0));
    assert.equal(norm(top.j) + norm(bottom.j), 0);
    assert.equal(cable.peakTopTension + cable.peakBottomTension, 0);
  }
});

test('受拉后快速回缩，阻尼不会推开两端，历史峰值保留', () => {
  const top = point(vec(0, 0, 3.003)), bottom = point(vec());
  const cable = createCable(top, bottom, { length: 3, gravity: 0, damping: 500 });
  cable.step(1 / 480);
  near(cable.topTension, 100, 1e-8, '均匀预伸长');
  top.v.z = -0.5;
  bottom.v.z = 0.5;
  cable.step(1 / 480);
  assert.equal(cable.topTension + cable.bottomTension, 0);
  near(cable.peakTopTension, 100, 1e-8, '上端峰值');
  near(cable.peakBottomTension, 100, 1e-8, '下端峰值');
});

// 从下端第一次受力到再次松开，直接对端口冲量求和，并独立核对动量变化。
function drop(hz, segments = 8) {
  const { cable, advance, bottom, top } = suspended({ slack: 0.2, segments });
  const dt = 1 / hz;
  let onset, impulse = 0, peak = 0, topPeak = 0, minimum = Infinity;
  for (let i = 0; i < hz / 2; i++) {
    advance(dt);
    assert.ok(cable.tensions.every(tension => tension >= 0));
    near(bottom.j.z, cable.bottomTension * dt, 1e-10, '下端冲量');
    near(-top.j.z, cable.topTension * dt, 1e-10, '上端冲量');
    if (cable.bottomTension > 0) onset ??= (i + 1) * dt;
    minimum = Math.min(minimum, bottom.p.z);
    impulse += bottom.j.z;
    peak = Math.max(peak, bottom.j.z * hz);
    topPeak = Math.max(topPeak, -top.j.z * hz);
    if (onset && cable.bottomTension === 0) {
      near(impulse, 20 * (bottom.v.z + G * (i + 1) * dt), 1e-8, '重张紧动量平衡');
      near(onset, Math.sqrt(0.4 / G), dt, '首次端部受力时刻');
      near(peak, cable.peakBottomTension, 1e-8, '下端逐步峰值');
      near(topPeak, cable.peakTopTension, 1e-8, '上端逐步峰值');
      assert.ok(bottom.v.z > 0 && bottom.v.z < Math.sqrt(0.4 * G));
      return { peak, topPeak, impulse, stretch: -minimum };
    }
  }
  assert.fail('未测得完整的重张紧与释放过程');
}

test('重张紧后反弹并释放，步长减半时两端峰值、冲量、最大伸长收敛', () => {
  const results = [120, 240, 480, 960, 1920, 3840].map(hz => drop(hz));
  const fine = results.at(-1);
  near(fine.peak, 1653, 3, '细步下端峰值 N');
  near(fine.impulse, 87.13, 0.1, '细步冲量 N·s');
  for (const key of Object.keys(fine)) {
    for (let i = 2; i < results.length; i++) {
      const before = Math.abs(results[i - 2][key] - results[i - 1][key]);
      const after = Math.abs(results[i - 1][key] - results[i][key]);
      assert.ok(after < 0.75 * before, `${key} 加密后差值 ${after}，前次 ${before}`);
    }
    near(results[2][key], fine[key], 0.065 * fine[key], `480 Hz ${key}`);
  }
});

test('固定 480 Hz 加密索段，重张紧两端峰值及冲量接近 64 段结果', () => {
  const fine = drop(480, 64);
  for (const n of [4, 8, 16, 32]) {
    const result = drop(480, n);
    for (const key of Object.keys(fine)) near(result[key], fine[key], fine[key] * 0.001, `${n} 段 ${key}`);
  }
});

function period(hz, options = {}) {
  const { bottom, advance } = suspended({ angle: Math.PI / 180, ...options });
  let first;
  for (let i = 0; i < hz * 9; i++) {
    const x = bottom.p.x;
    advance(1 / hz);
    if (x > 0 && bottom.p.x <= 0) {
      const crossing = (i + x / (x - bottom.p.x)) / hz;
      if (first !== undefined) return crossing - first;
      first = crossing;
    }
  }
  assert.fail('未测得摆周期');
}

test('小摆周期接近轻索理论值，重索周期随分段数加密收敛', () => {
  const ideal = 2 * Math.PI * Math.sqrt(3 / G);
  for (const hz of [120, 480]) near(period(hz), ideal, 0.002 * ideal, `${hz} Hz 周期`);
  const periods = [4, 8, 16, 32, 64].map(segments => period(480, { length: 6, linearDensity: 0.5, segments }));
  for (let i = 2; i < periods.length; i++) {
    assert.ok(Math.abs(periods[i] - periods[i - 1]) < 0.65 * Math.abs(periods[i - 1] - periods[i - 2]));
  }
  near(periods[1], periods.at(-1), 0.01, '8 与 64 段摆周期');
});

test('逐段按中点和时刻采风，法向相对风的合冲量与离散积分相符', () => {
  const dt = 1 / 120, segments = 4;
  const top = point(vec(0, 0, 4), Infinity, vec(1));
  const bottom = point(vec(), Infinity, vec(1));
  const cable = createCable(top, bottom, { length: 5, gravity: 0, segments, diameter: 0.02, Cd: 1 });
  const calls = [];
  const wind = { sample(p, t) {
    calls.push([p, t]);
    return { x: 1 + p.z, y: 0, z: 20, rho: 1 + p.z };
  } };
  const before = cable.nodes();
  assert.equal(cable.step(dt, wind, 3.5), cable);
  assert.deepEqual(calls, [3.5, 2.5, 1.5, 0.5].map(z => [vec(0, 0, z), 3.5]));
  assert.equal(cable.topTension + cable.bottomTension, 0);
  const after = cable.nodes();
  const forces = [3.5, 2.5, 1.5, 0.5].map(z => 0.5 * (1 + z) * 0.02 * z ** 2);
  const nodeMass = cable.mass / (segments - 1);
  let impulse = 0;
  for (let i = 1; i < segments; i++) {
    const dv = (after[i].x - before[i].x) / dt - 1;
    impulse += dv * nodeMass;
    near(after[i].z, before[i].z, 1e-12, '沿轴无风阻');
    near(after[i].y, 0, 1e-12, '无北向风阻');
  }
  near(impulse, dt * forces.reduce((a, b) => a + b), 1e-12, '风阻总冲量');
  near(after[1].x, dt + dt ** 2 * (forces[0] + forces[1] / 2) / nodeMass, 1e-12, '首段风阻归集');
});

test('同速随风无横向力，静止空气对横移索产生阻力，镜像风使两端同向受力', () => {
  function run(speed, air) {
    const top = point(vec(0, 0, 3.003), Infinity, vec(speed));
    const bottom = point(vec(), Infinity, vec(speed));
    const cable = createCable(top, bottom, { length: 3, gravity: 0 });
    const dt = 1 / 480;
    const wind = { sample: () => ({ x: air, y: 0, z: -3, rho: 1.2 }) };
    for (let i = 0; i < 480; i++) {
      cable.step(dt, wind, i * dt);
      top.drift(dt);
      bottom.drift(dt);
    }
    return [cable.nodes()[4].x - top.p.x, top.j.x, bottom.j.x];
  }
  const still = run(5, 5), east = run(0, 5), west = run(5, 0);
  for (let i = 0; i < still.length; i++) {
    near(still[i], 0, 1e-10, '随风');
    assert.ok(east[i] > 0);
    near(west[i], -east[i], 1e-10, '相对风镜像');
  }
});

test('自由系统含索质量的三轴总动量守恒，刚体端口每步只受一次冲量', () => {
  const top = point(vec(1, 2, 3), 35, vec(1, -2, 0.4));
  const bottom = point(vec(-1, 1, 1), 20, vec(-1, 0.5, 0.2));
  const cable = createCable(top, bottom, { length: 3, gravity: 0, segments: 12 });
  const dt = 1 / 120;
  const expected = {};
  for (const a of axes) expected[a] = 35 * top.v[a] + 20 * bottom.v[a] + cable.mass * (top.v[a] + bottom.v[a]) / 2;
  let before = cable.nodes();
  for (let i = 0; i < 600; i++) {
    cable.step(dt);
    assert.deepEqual(top.p, before[0]);
    assert.deepEqual(bottom.p, before.at(-1));
    top.drift(dt);
    bottom.drift(dt);
    const nodes = cable.nodes();
    for (const a of axes) {
      let total = 35 * top.v[a] + 20 * bottom.v[a];
      for (let j = 1; j < nodes.length - 1; j++) {
        total += cable.mass / (nodes.length - 2) * (nodes[j][a] - before[j][a]) / dt;
      }
      near(total, expected[a], 1e-9, `第 ${i} 步 ${a} 动量`);
    }
    before = nodes;
  }
  assert.ok(cable.peakTopTension > 10 && cable.peakBottomTension > 10);
  assert.equal(top.calls, 600);
  assert.equal(bottom.calls, 600);
});

test('偏心挂点的非对角逆质量响应与步末各段本构、冲量方向一致', () => {
  const top = point(vec(0, 0, 3), 35, vec(2, 1, 1));
  const bottom = point(vec(), 20, vec(-1, 0.5, -1));
  // W = 0.2 I - 0.03 r rᵀ，模拟非共轴的力和挂点速度增量。
  const r = vec(1, -2, 1);
  function response(j) {
    const dv = vec();
    for (const a of axes) dv[a] = 0.2 * j[a] - 0.03 * r[a] * dot(r, j);
    return dv;
  }
  bottom.invMass = d => {
    near(norm(d), 1, 1e-12, '查询方向须为单位向量');
    return dot(d, response(d));
  };
  bottom.impulse = j => {
    bottom.j = j;
    const dv = response(j);
    for (const a of axes) bottom.v[a] += dv[a];
  };
  const cable = createCable(top, bottom, { length: 3, gravity: 0 });
  const dt = 1 / 120;
  cable.step(dt);
  top.drift(dt);
  bottom.drift(dt);
  const nodes = cable.nodes();
  for (let i = 0; i < 8; i++) {
    const d = sub(nodes[i + 1], nodes[i]);
    const expected = (100000 / (3 / 8) + 800 / dt) * (norm(d) - 3 / 8);
    assert.ok(expected > 0);
    near(cable.tensions[i], expected, 1e-5, `第 ${i + 1} 段步末本构`);
    if (i === 0 || i === 7) {
      const j = i === 0 ? top.j : bottom.j;
      const sign = i === 0 ? 1 : -1;
      for (const a of axes) near(j[a], sign * dt * expected * d[a] / norm(d), 1e-7, `端部冲量 ${a}`);
    }
  }
});

test('2–30 m 运动吊点、变向横风、松紧转换在 120 和 480 Hz 均保持有限', () => {
  const wind = { sample: (p, t) => ({ x: 8 * Math.cos(2 * t), y: 4, z: 0, rho: 1.2 }) };
  for (const hz of [120, 480]) for (const length of [2, 6, 30]) {
    const { top, bottom, cable } = suspended({ length, slack: 0.2, altitude: 3000 });
    const dt = 1 / hz;
    for (let i = 0; i < 10 * hz; i++) {
      const t = i * dt;
      top.v.x = 4 * Math.sin(1.3 * t);
      top.v.y = Math.sin(4.8 * t);
      top.v.z = 2 * Math.cos(7 * t);
      bottom.v.z -= G * dt;
      cable.step(dt, wind, t);
      top.drift(dt);
      bottom.drift(dt);
      assert.ok(cable.tensions.every(f => f >= 0 && f < 10000));
      assert.ok(norm(sub(top.p, bottom.p)) < 1.1 * length);
    }
    assert.ok(cable.peakTopTension > 200 && cable.peakBottomTension > 200);
  }
});

test('快照不泄露活动节点，非法配置、步长与风样本显式报错', () => {
  const top = point(vec(0, 0, 3)), bottom = point(vec());
  for (const invalid of [{ length: 0 }, { segments: 1 }, { segments: 2.5 }, { EA: Infinity },
    { gravity: -1 }, { damping: -1 }, { linearDensity: 0 }, { diameter: -1 }, { Cd: NaN }]) {
    assert.throws(() => createCable(top, bottom, { length: 3, ...invalid }), RangeError);
  }
  const cable = createCable(top, bottom, { length: 3 });
  const saved = cable.nodes();
  for (const p of cable.nodes()) p.z = 500;
  assert.deepEqual(cable.nodes(), saved);
  for (const dt of [0, -1, Infinity, NaN]) assert.throws(() => cable.step(dt), RangeError);
  assert.throws(() => cable.step(1 / 120, { sample: () => ({ ...vec(), rho: -1 }) }), RangeError);
  assert.deepEqual(cable.nodes(), saved);
  assert.equal(top.calls + bottom.calls, 0);
});

test('无外力时张紧与回弹不增加机械能，增大轴向阻尼会耗散更多能量', () => {
  function release(damping) {
    const top = point(vec(0, 0, 3.03)), bottom = point(vec(), 20);
    const cable = createCable(top, bottom, { length: 3, gravity: 0, damping });
    const dt = 1 / 480, rest = 3 / 8;
    let before = cable.nodes(), energy = 0.5 * (100000 / 3) * 0.03 ** 2;
    for (let step = 0; step < 120; step++) {
      cable.step(dt);
      bottom.drift(dt);
      const nodes = cable.nodes();
      let next = 0.5 * 20 * norm(bottom.v) ** 2;
      for (let i = 1; i < nodes.length; i++) {
        const extension = Math.max(0, norm(sub(nodes[i], nodes[i - 1])) - rest);
        next += 0.5 * (100000 / rest) * extension ** 2;
        if (i < 8) next += 0.5 * (cable.mass / 7) * (norm(sub(nodes[i], before[i])) / dt) ** 2;
      }
      assert.ok(next <= energy + 1e-8, `第 ${step} 步能量 ${energy} → ${next}`);
      energy = next;
      before = nodes;
    }
    return energy;
  }
  const undamped = release(0), damped = release(500);
  assert.ok(undamped > 12 && damped < 0.7 * undamped);
});
