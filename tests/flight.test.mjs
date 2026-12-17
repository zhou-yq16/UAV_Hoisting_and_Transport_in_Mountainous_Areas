import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlight } from '../web/core/flight.mjs';
import { buildTerrain } from '../web/core/pads.mjs';
import { geometry, surface, support } from '../web/core/terrain.mjs';

const near = (a, b, eps = 1e-8) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const zero = { x: 0, y: 0, z: 0 };
function base(fn = () => 0, stepX = 30, stepY = 30) {
  const size = geometry({ nx: 2 * Math.ceil(150 / stepX) + 1, ny: 2 * Math.ceil(30 / stepY) + 1, stepX, stepY });
  const { nx, ny, halfX, halfY } = size;
  const heights = Array.from({ length: nx * ny }, (_, i) =>
    fn(i % nx * stepX - halfX, Math.floor(i / nx) * stepY - halfY));
  return { ...size, heights, mask: heights.map(() => 1), light: heights.map(() => 1) };
}
function flat(z = 0) {
  return { ...base(() => z), pads: [{ id: 'A', x: 0, y: 0, z }, { id: 'B', x: 80, y: 0, z }] };
}
function training(fn, start = 0) {
  return buildTerrain({ ...base(fn), source: 'synthetic' }, [
    { id: 'A', x: start, y: 0 }, { id: 'B', x: start + 80, y: 0 },
  ]);
}
function run(f, seconds, input = {}, observe) {
  let s;
  for (let i = 0; i < seconds * 120; i++) {
    s = f.step(input);
    observe?.(s);
    if (s.error || s.done) break;
  }
  return s;
}
function carry(f, rise = 4, east = 16, observe) {
  for (const [seconds, input] of [[rise, { up: 1 }], [1, {}], [east, { east: 1 }], [5, {}],
    [8.5, { up: -1 }], [1, {}]]) {
    const s = run(f, seconds, input, observe);
    assert.equal(s.error, '', `t=${s.time} ${s.error}`);
  }
  return f.step({ release: true });
}

test('A 预挂、几何中心、独立快照和 120 Hz 两端速度', () => {
  for (const [kind, half, top] of [['box', 0.5, 1], ['beam', 0.2, 1.3]]) {
    const f = createFlight(flat(2800), { kind });
    const s = f.snapshot();
    assert.deepEqual(s.cargo, { x: 0, y: 0, z: 2800 + half });
    near(s.hook.z, 2800 + top);
    near(s.agl, 6 + top);
    assert.deepEqual([s.time, s.grounded, s.attached, s.taut, s.tension, s.swing], [0, true, true, true, 0, 0]);
    const t = f.step({ up: 1 });
    assert.equal(t.time, 1 / 120);
    for (const key of ['drone', 'hook']) {
      near(t[`${key}Velocity`].z, (t[key].z - s[key].z) * 120);
      near(t[`${key}Velocity`].z, 2 / 120);
    }
    assert.equal(s.time, 0);
    const copy = JSON.parse(JSON.stringify(t));
    for (const key of ['drone', 'cargo', 'hook', 'droneVelocity', 'hookVelocity']) t[key].z = -99;
    assert.deepEqual(f.snapshot(), copy);
  }
});

test('接地松绳、重新张紧、悬停静载，提前脱钩不锁死或排队', () => {
  const f = createFlight(flat());
  const rejected = f.step({ release: true });
  assert.ok(rejected.notice && !rejected.error && rejected.attached);
  const s = run(f, 1, { up: -1, east: 1 });
  assert.ok(s.grounded && s.slack > 0 && !s.taut);
  assert.equal(s.swing, null);
  assert.equal(s.tension, 0);
  assert.equal(s.drone.x, 0);
  assert.deepEqual(s.hookVelocity, zero);
  run(f, 3, { up: 1 });
  const t = run(f, 2);
  assert.ok(t.taut && !t.grounded && !t.notice);
  near(t.tension, 196.2, 1e-5);
  near(t.swing, 0);
  assert.ok(f.step({ release: true }).attached);
});

test('对角限速、偏航不改变 ENU、松杆刹停、同一输入可复现', () => {
  function steer() {
    const f = createFlight(flat());
    run(f, 2, { up: 1 });
    const s = run(f, 3, { east: 2, north: 1, yaw: -1 });
    near(s.yaw, -1.5 * Math.PI);
    near(s.speed, 5);
    near(s.drone.x, s.drone.y);
    assert.ok(s.swing > 0 && s.hookVelocity.x > 0);
    const t = run(f, 3);
    near(t.speed, 0);
    near(Math.hypot(t.drone.x, t.drone.y), 15);
    return t;
  }
  assert.deepEqual(steer(), steer());
});

test('平地训练场 80 m，箱体无风与长梁侧风全流程，逐步检查索长、净空和终态', () => {
  const grid = training(() => 0);
  for (const [kind, windY] of [['box', 0], ['beam', 5]]) {
    const f = createFlight(grid, { kind, windY });
    let maxSwing = 0;
    const end = carry(f, 4, 16, s => {
      assert.ok(s.attached && !s.done);
      assert.ok(distance(s.drone, s.hook) <= 6 + 1e-8);
      assert.ok(s.tension >= 0 && s.clearance >= 0);
      near(s.clearance, s.cargo.z - (kind === 'box' ? 0.5 : 0.2));
      if (!s.taut) assert.deepEqual([s.swing, s.tension], [null, 0]);
      maxSwing = Math.max(maxSwing, s.swing ?? 0);
    });
    assert.ok(maxSwing > 5 && maxSwing < 30);
    assert.ok(end.grounded && end.inB && end.done && !end.attached);
    assert.deepEqual([end.swing, end.tension, end.slack], [null, null, null]);
    assert.equal(end.time, 4261 / 120);
    near(end.drone.x, 80);
    if (windY) assert.ok(end.cargo.y > 0.1);
    else near(end.cargo.y, 0);
    assert.deepEqual(f.step({ up: 1 }), end);
  }
});

test('负高程斜坡训练场使用整平面，按零海拔限重，保留局部高程', () => {
  const grid = training((x, y) => 0.1 * x + 0.05 * y, -120);
  near(surface(grid, -120, 0).z, -12);
  near(support(grid, -120, 0, 4, 0.4).gap, 0);
  const s = carry(createFlight(grid, { kind: 'beam', mass: 53.8 }), 8);
  assert.ok(s.done);
  near(s.cargo.z, -3.8);
  near(s.agl, 6.8);
  assert.throws(() => createFlight(grid, { mass: 53.81 }), /质量/);
});

test('梁中心进入 B 但西端越界，拒绝脱钩后可再起吊', () => {
  const f = createFlight(flat(), { kind: 'beam' });
  const s = carry(f, 4, 13.2);
  assert.ok(s.cargo.x > 65 && s.cargo.x < 67);
  assert.ok(!s.inB && s.grounded && s.attached && !s.done && s.notice);
  assert.ok(!run(f, 2, { up: 1 }).grounded);
});

test('运输遇突脊，梁端先于中心碰撞，保留最后安全姿态并冻结', () => {
  const grid = { ...base(x => x === 40 ? 6 : 0, 1, 5), pads: flat().pads };
  const f = createFlight(grid, { kind: 'beam' });
  run(f, 2, { up: 1 });
  const s = run(f, 15, { east: 1 });
  assert.match(s.error, /载荷.*碰撞/);
  assert.ok(!s.done && s.attached && s.cargo.x < 38 && s.clearance >= 0);
  near(surface(grid, s.cargo.x, s.cargo.y).z, 0);
  assert.deepEqual(f.step({ release: true }), s);
});

test('无效格和越界均终止，机体接近挂钩时终止', () => {
  const grid = flat();
  grid.mask[grid.nx + 3] = 0;
  const f = createFlight(grid);
  run(f, 2, { up: 1 });
  assert.match(run(f, 30, { east: -1 }).error, /无效地形/);
  const g = createFlight(flat());
  run(g, 2, { up: 1 });
  assert.match(run(g, 10, { north: 1 }).error, /越界/);
  assert.match(run(createFlight(flat()), 7, { up: -1 }).error, /吊钩/);
});

test('非法配置、真实海拔与总质量限制，升高后重新核算', () => {
  for (const config of [{ mass: 0 }, { mass: NaN }, { kind: 'other' }, { length: 1.9 },
    { length: 31 }, { windX: 9, windY: 9 }, { windY: Infinity }])
    assert.throws(() => createFlight(flat(), config), RangeError);
  assert.throws(() => createFlight({ ...flat(), pads: [] }), /平台/);
  assert.throws(() => createFlight(flat(-1)), /海拔/);
  assert.throws(() => createFlight(flat(4501)), /海拔/);
  assert.throws(() => createFlight(flat(4400), { mass: 40 }), /质量/);
  const f = createFlight(flat(4490));
  assert.match(run(f, 4, { up: 1 }).error, /海拔/);
  const g = createFlight(flat(3990), { mass: 43.9 });
  assert.match(run(g, 4, { up: 1 }).error, /质量/);
});

test('分别检查机体边缘和长主索途经的障碍', () => {
  const edge = { ...base((x, y) => x === 40 && y === 1 ? 20 : 0, 1, 0.25), pads: flat().pads };
  const rope = { ...base(x => x === 40 ? 26 : 0, 1, 5), pads: flat().pads };
  for (const [grid, length, reason] of [[edge, 6, /机体与地形/], [rope, 30, /主索与地形/]]) {
    const f = createFlight(grid, { length });
    run(f, 4, { up: 1 });
    const s = run(f, 12, { east: 1 });
    assert.match(s.error, reason);
    assert.ok(!s.done && s.clearance > 0);
  }
});

test('B 区接地后仍在下降时拒绝脱钩，提示跨帧，松杆停稳后须重新触发', () => {
  const f = createFlight(flat());
  run(f, 4, { up: 1 });
  run(f, 1);
  run(f, 16, { east: 1 });
  run(f, 5);
  const s = run(f, 8.5, { up: -1 });
  assert.ok(s.inB && s.grounded && s.speed > 0.15);
  assert.match(f.step({ release: true }).notice, /停稳/);
  assert.ok(run(f, 0.1).notice);
  const parked = run(f, 1);
  assert.ok(!parked.done && !parked.notice && parked.attached);
  assert.ok(f.step({ release: true }).done);
});
