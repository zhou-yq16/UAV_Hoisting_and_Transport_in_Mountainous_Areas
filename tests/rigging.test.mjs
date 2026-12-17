import test from 'node:test';
import assert from 'node:assert/strict';
import { surface } from '../web/core/terrain.mjs';
import { inspectSite, attachRope, projectLine } from '../web/core/rigging.mjs';

// 范围 x ∈ [-3,3]，y ∈ [-2,2]，东西与南北步距不同。
function grid(fn = () => 0) {
  const nx = 25, ny = 9, stepX = 0.25, stepY = 0.5;
  const heights = Array.from({ length: nx * ny }, (_, i) =>
    fn((i % nx - 12) * stepX, (Math.floor(i / nx) - 4) * stepY));
  return { nx, ny, stepX, stepY, heights, mask: heights.map(() => 1) };
}
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function checkClearance(g, site) {
  assert.equal(site.allowed, true, site.reason);
  near(site.center.z - site.height / 2, site.bottom);
  for (let j = 0; j <= 10; j++) for (let i = 0; i <= 40; i++) {
    const x = site.center.x + (i / 40 - 0.5) * site.width;
    const y = site.center.y + (j / 10 - 0.5) * site.depth;
    const gap = site.bottom - surface(g, x, y).z;
    assert.ok(gap >= -1e-9 && gap <= site.gap + 1e-9, `${x},${y} 间隙 ${gap}`);
  }
}

test('方网格零高程箱体，单吊点位于顶面正中', () => {
  const g = { n: 3, step: 30, heights: Array(9).fill(0), mask: Array(9).fill(1) };
  const s = inspectSite(g, -3, 5, 'box');
  checkClearance(g, s);
  assert.deepEqual([s.bottom, s.gap, s.lift], [0, 0, 0]);
  assert.deepEqual(s.center, { x: -3, y: 5, z: 0.5 });
  assert.deepEqual(s.hook, { x: -3, y: 5, z: 1 });
  assert.deepEqual(s.eyes, [s.hook]);
});

test('矩形网格缓坡，两类载荷按完整底面最高点初始化，长梁吊带等长', () => {
  const g = grid((x, y) => 3000 + 0.005 * x - 0.025 * y);
  for (const kind of ['box', 'beam']) {
    const s = inspectSite(g, 0.25, -0.5, kind);
    checkClearance(g, s);
    near(s.gap, 0.03);
    near(s.lift, 0.015);
    near(s.bottom, 3000.02875);
    if (kind === 'beam') {
      near(s.hook.z, s.bottom + 1.3);
      assert.deepEqual(s.eyes.map(p => p.x), [-0.95, 1.45]);
      for (const eye of s.eyes) near(distance(eye, s.hook), 1.5);
    }
  }
});

test('长梁底面内部凸点高于中心和四角，按凸点抬升', () => {
  const g = grid((x, y) => x === 1.25 && y === 0 ? 0.035 : 0);
  const s = inspectSite(g, 0, 0, 'beam');
  checkClearance(g, s);
  near(s.bottom, 0.035);
  near(s.lift, 0.035);
  near(s.gap, 0.035);
});

test('间隙等于限值可用，超限保留诊断，同一坡地对两种载荷判定不同', () => {
  for (const [kind, grade, gap] of [['box', 0.05, 0.05], ['beam', 0.01, 0.04]]) {
    const g = grid(x => 3000 + grade * x);
    const s = inspectSite(g, 0, 0, kind);
    checkClearance(g, s);
    near(s.gap, gap);
    assert.equal(inspectSite(grid(x => (grade + 1e-5) * x), 0, 0, kind).allowed, false);
  }
  const g = grid(x => x * 0.02);
  assert.ok(inspectSite(g, 0, 0, 'box').allowed);
  assert.ok(!inspectSite(g, 0, 0, 'beam').allowed);
  const steep = inspectSite(grid(x => x * 0.2), 0, 0, 'box');
  assert.equal(steep.allowed, false);
  assert.match(steep.reason, /间隙/);
  near(steep.bottom, 0.1);
  near(steep.gap, 0.2);
  near(steep.lift, 0.1);
  assert.equal(steep.hook, undefined);
  assert.throws(() => attachRope(steep, { x: 0, y: 0, z: 3 }, 3), RangeError);
});

test('中心有效仍须检查边缘越界、掩膜和非有限高程，无法测量时返回 null', () => {
  const g = grid(), hole = grid(), bad = grid();
  hole.mask[4 * g.nx + 18] = 0;
  bad.heights[4 * g.nx + 18] = NaN;
  assert.ok(surface(hole, 0, 0));
  assert.ok(inspectSite(hole, 0, 0, 'box').allowed);
  assert.ok(inspectSite(g, 1, 1.8, 'beam').allowed);
  for (const args of [[g, 1.01, 0, 'beam'], [g, 0, 1.51, 'box'], [g, 4, 0, 'box'],
    [hole, 0, 0, 'beam'], [hole, 1.5, 0, 'box'], [bad, 0, 0, 'beam'], [g, NaN, 0, 'box'],
    [g, 0, Infinity, 'box'], [g, 0, 0, 'unknown'], [null, 0, 0, 'box']]) {
    const s = inspectSite(...args);
    assert.equal(s.allowed, false);
    assert.ok(s.reason.length);
    assert.deepEqual([s.bottom, s.gap, s.lift], [null, null, null]);
  }
});

test('挂接检查三维端距和上下关系，拒绝短索，松绳不改变初始几何', () => {
  for (const kind of ['box', 'beam']) {
    const s = inspectSite(grid(), 0, 0, kind);
    const a = { x: 3, y: 0, z: s.hook.z + 4 };
    const line = attachRope(s, a, 5.2);
    assert.equal(line.state, 'slack');
    near(line.slack, 0.2);
    assert.deepEqual(line.b, s.hook);
    assert.equal(attachRope(s, a, 5).state, 'taut');
    for (const length of [4.99, 0, Infinity]) assert.throws(() => attachRope(s, a, length), RangeError);
    assert.throws(() => attachRope(s, s.hook, 5), RangeError);
    assert.throws(() => attachRope(s, { ...a, z: NaN }, 5), RangeError);
  }
});

const pair = { a: { x: 1, y: 2, z: 4 }, b: { x: 3, y: 3, z: 2 },
  length: 1.5, invA: 1, invB: 0.5, dt: 0.01 };

test('斜索按逆质量分摊修正，保持质心，迭代后反力不丢失', () => {
  let p = projectLine(pair);
  for (let i = 0; i < 8; i++) {
    assert.equal(p.state, 'taut');
    near(distance(p.a, p.b), pair.length);
    near(p.lambda, 1);
    near(p.tension, 10000);
    for (const axis of ['x', 'y', 'z']) {
      near(p.a[axis], pair.a[axis] + (pair.b[axis] - pair.a[axis]) / 3);
      near(p.a[axis] + 2 * p.b[axis], pair.a[axis] + 2 * pair.b[axis]);
    }
    p = projectLine({ ...pair, ...p });
  }
});

test('固定端竖直静载，三种子步均恢复索长和 196.2 N', () => {
  const site = inspectSite(grid(), 0, 0, 'beam');
  const line = attachRope(site, { x: 0, y: 0, z: site.hook.z + 3 }, 3);
  for (const dt of [1 / 60, 1 / 120, 1 / 240]) {
    const b = { ...line.b, z: line.b.z - 9.81 * dt ** 2 };
    const p = projectLine({ ...line, b, invA: 0, invB: 1 / 20, dt });
    assert.deepEqual(p.a, line.a);
    near(p.b.z, site.hook.z);
    near(p.tension, 196.2, 1e-8);
  }
});

test('松绳与重合端点无推力，累计乘子可部分回退和完全释放', () => {
  const loose = projectLine({ ...pair, length: 4 });
  assert.deepEqual(loose.a, pair.a);
  assert.deepEqual(loose.b, pair.b);
  assert.equal(loose.tension, 0);
  near(loose.slack, 1);
  const partial = projectLine({ ...pair, length: 3.75, lambda: 1 });
  near(partial.lambda, 0.5);
  near(distance(partial.a, partial.b), 3.75);
  const free = projectLine({ ...pair, length: 4, lambda: 0.5 });
  near(free.slack, 0.25);
  assert.equal(free.tension, 0);
  const same = projectLine({ ...pair, a: pair.b, lambda: 1 });
  assert.deepEqual(same.a, same.b);
  assert.equal(same.state, 'slack');
  assert.equal(same.lambda, 0);
});

test('拒绝无效端点、逆质量、索长、乘子和步长', () => {
  for (const patch of [{ b: {} }, { invA: 0, invB: 0 }, { invA: -1 }, { invB: NaN },
    { length: 0 }, { lambda: -1 }, { lambda: NaN }, { dt: 0 }]) {
    assert.throws(() => projectLine({ ...pair, ...patch }), RangeError);
  }
});

test('从松绳到拉直再回松，新子步清空乘子且无残余张力', () => {
  const site = inspectSite(grid(), 0, 0, 'box');
  const line = attachRope(site, { x: 0, y: 0, z: 3.8 }, 3);
  const step = (previous, z) => projectLine({ ...previous, a: { x: 0, y: 0, z },
    invA: 0, invB: 1 / 20, dt: 0.01, lambda: 0 });
  const loose = step(line, 3.9);
  near(loose.slack, 0.1);
  assert.equal(loose.tension, 0);
  const taut = step(loose, 4.01);
  assert.equal(taut.state, 'taut');
  near(taut.b.z, 1.01);
  assert.ok(taut.tension > 0);
  const released = step(taut, 4);
  near(released.slack, 0.01);
  near(released.b.z, taut.b.z);
  assert.equal(released.tension, 0);
});
