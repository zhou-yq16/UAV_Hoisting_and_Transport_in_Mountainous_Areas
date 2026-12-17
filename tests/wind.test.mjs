import test from 'node:test';
import assert from 'node:assert/strict';
import { geometry, surface } from '../web/core/terrain.mjs';
import { buildTerrain } from '../web/core/pads.mjs';
import { createWind, windArrows, treePoints } from '../web/core/wind.mjs';

function grid(fn = () => 0) {
  const g = geometry({ nx: 17, ny: 13, stepX: 20, stepY: 30 });
  const heights = Float64Array.from({ length: g.nx * g.ny }, (_, i) =>
    fn(i % g.nx * g.stepX - g.halfX, Math.floor(i / g.nx) * g.stepY - g.halfY));
  return { ...g, heights, source: 'synthetic', mask: new Uint8Array(heights.length).fill(1),
    light: new Float32Array(heights.length).fill(1) };
}
const near = (a, b, eps = 1e-10) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const vector = ({ x, y, z }) => [x, y, z];
const turbulent = { windX: 4, windY: -3, gust: 0.6, seed: 42, shear: 0.2, terrainWind: true };
const mountain = () => grid((x, y) => 3000 + 0.25 * x + 12 * Math.sin(y / 35));

test('W1 零风在坡面和强扰动下严格为零，密度仍有效', () => {
  const wind = createWind(mountain(), { gust: 1 });
  for (const z of [2980, 3000, 3010, 3300]) {
    const v = wind.sample({ x: 0, y: 0, z }, 4.2);
    assert.deepEqual(vector(v), [0, 0, 0]);
    assert.ok(v.rho > 0);
  }
});

test('W1 四正向和离地切变，平地抬升 3000 m 不改变风矢量', () => {
  for (const [windX, windY] of [[5, 0], [-5, 0], [0, 5], [0, -5]]) {
    for (const ground of [0, 3000]) {
      const wind = createWind(grid(() => ground), { windX, windY });
      for (const h of [-1, 0, 1, 10, 20]) {
        const v = wind.sample({ x: -15, y: 25, z: ground + h }, 3);
        const gain = h <= 0 ? 0 : (h / 10) ** 0.2;
        near(v.x, windX * gain);
        near(v.y, windY * gain);
        near(v.z, 0);
      }
    }
  }
  const sample = z => createWind(() => z, turbulent).sample({ x: 15, y: -12, z: z + 23 }, 7);
  assert.deepEqual(vector(sample(3000)), vector(sample(0)));
  assert.ok(sample(3000).rho < sample(0).rho);
});

test('密度按世界海拔变化，同压温度修正与绝对温度成反比', () => {
  const rho = (z, config, ground = -1) => createWind(() => ground, config).sample({ x: 0, y: 0, z }).rho;
  near(rho(0), 1.225, 0.0001);
  near(rho(3000), 0.9091, 0.0001);
  near(rho(4500), 0.7768, 0.0001);
  near(rho(3000, {}, 2980), rho(3000));
  near(rho(3000, { temperatureC: 30 }) / rho(3000, { temperatureC: 0 }), 273.15 / 303.15);
  near(rho(0, { seaLevelPressurePa: 90000, temperatureC: 15 }), 90000 / (287.05 * 288.15));
});

test('W2 斜坡迎风抬升、背风下沉，高处地形影响减弱，关闭地形风保留 AGL', () => {
  const g = grid((x, y) => x * 0.3 + y * 0.1);
  const east = createWind(g, { windX: 5 }), west = createWind(g, { windX: -5 });
  const p = { x: 0, y: 0, z: 10 };
  const a = east.sample(p), b = west.sample(p);
  assert.ok(a.x > 5 && a.y < 0 && a.z > 0);
  assert.ok(Math.abs(b.x) < 5 && b.y < 0 && b.z < 0);
  assert.ok(east.sample({ ...p, z: 150 }).z < a.z / 5);
  const off = createWind(g, { windX: 5, terrainWind: false });
  assert.deepEqual(vector(off.sample({ x: 20, y: 30, z: 19 })), [5, 0, 0]);
  const synthetic = createWind({ surface: (x, y) => ({ z: x * 0.3 + y * 0.1 }) }, { windX: 5 });
  assert.deepEqual(synthetic.sample(p), a);
});

test('W2 山脊与峡谷在同层产生不同速度，谷两侧出现相反横向偏转', () => {
  const ridge = createWind(grid((x, y) => -Math.abs(y) * 0.5), { windX: 6 });
  const valley = createWind(grid((x, y) => Math.abs(y) * 0.5), { windX: 6 });
  const p = { x: 0, y: 0, z: 10 };
  assert.ok(ridge.sample(p).x > 6 && valley.sample(p).x < 6);
  const north = valley.sample({ x: 0, y: 60, z: 40 }), south = valley.sample({ x: 0, y: -60, z: 40 });
  assert.ok(north.y < 0 && south.y > 0);
  near(north.y, -south.y);
});

test('时空扰动可重放，改变种子、位置、时间会改变风向，绘图不推进随机流', () => {
  const g = grid(), config = { ...turbulent }, w = createWind(g, config);
  const p = { x: 1, y: 2, z: 10 }, v = w.sample(p, 4);
  config.gust = 0;
  const angle = v => Math.atan2(v.y, v.x);
  for (const u of [w.sample(p, 7), w.sample({ ...p, x: 61 }, 4), w.sample({ ...p, y: 52 }, 4),
    createWind(g, { ...turbulent, seed: 43 }).sample(p, 4)])
    assert.ok(Math.abs(angle(v) - angle(u)) > 1e-4);
  windArrows(g, w, 10);
  treePoints(g);
  assert.deepEqual(w.sample(p, 4), v);
  assert.deepEqual(createWind(g, turbulent).sample(p, 4), v);
});

test('跨网格边界、三角面、整平边缘及时间连续，接地时不跳变', () => {
  const g = buildTerrain(mountain(), [{ id: 'A', x: 0, y: 0 }]);
  const w = createWind(g, turbulent), d = 1e-7;
  for (const [x, y] of [[40, 3], [50, 15], [15, 0], [30, 0], [0, 30], [-160, -180]]) {
    const z = surface(g, x, y).z + 10;
    const a = w.sample({ x, y, z }, 2), b = w.sample({ x: x + d, y: y + d, z: z + d }, 2 + d);
    for (const axis of ['x', 'y', 'z', 'rho']) near(a[axis], b[axis], 1e-5);
  }
  const bare = createWind(g, { windX: 5, shear: 0, terrainWind: false });
  near(bare.sample({ x: 12, y: 0, z: 3000 + d }).x, 0, 1e-6);
  near(bare.sample({ x: 12, y: 0, z: 3010 }).x, 5);
});

test('W2 分层箭头在同一时刻逐点等于物理查询，平移镜头只改变筛选范围', () => {
  const g = buildTerrain(mountain(), [{ id: 'A', x: 0, y: 0 }]);
  const wind = createWind(g, turbulent), physics = createWind(g, turbulent);
  const options = { radius: 80, spacing: 20, levels: [3, 10, 50] }, t = 1.35;
  const points = windArrows(g, wind, t, options);
  assert.equal(points.length, 49 * 3);
  for (const p of points) {
    near(p.z, surface(g, p.x, p.y).z + p.level);
    assert.deepEqual([p.vx, p.vy, p.vz], vector(physics.sample(p, t)));
    near(p.speed, Math.hypot(p.vx, p.vy, p.vz));
  }
  const center = { x: 17, y: -13 };
  assert.deepEqual(windArrows(g, wind, t, { ...options, center, radius: 35 }),
    points.filter(p => Math.hypot(p.x - center.x, p.y - center.y) <= 35));
});

test('示意树在同一种子下可按区域重建，避开平台、过渡带、掩膜和边界外', () => {
  const base = mountain();
  base.mask[1] = 0;
  const g = buildTerrain(base, [{ id: 'A', x: -45, y: 10 }, { id: 'B', x: 60, y: 10 }]);
  const options = { seed: 37, spacing: 12 };
  const all = treePoints(g, options);
  assert.ok(all.length > 100);
  for (const p of all) {
    near(p.z, surface(g, p.x, p.y).z);
    assert.ok(p.height >= 4 && p.height <= 12);
    for (const pad of g.pads) assert.ok(Math.max(Math.abs(pad.x - p.x), Math.abs(pad.y - p.y)) > 30);
  }
  const center = { x: 15, y: 40 };
  assert.deepEqual(treePoints(g, { ...options, center, radius: 70 }),
    all.filter(p => Math.hypot(p.x - center.x, p.y - center.y) <= 70));
  assert.notDeepEqual(treePoints(g, { ...options, seed: 38 })[0], all[0]);
});

test('无效输入明确报错，绘图跳过缺值，拒绝无界或过密枚举', () => {
  const g = grid();
  for (const bad of [{ gust: -1 }, { gust: 1.1 }, { seed: 0.1 }, { windY: NaN }, { windX: Infinity },
    { shear: -1 }, { terrainWind: 1 }, { temperatureC: -273.15 }, { seaLevelPressurePa: 0 }])
    assert.throws(() => createWind(g, bad), RangeError);
  g.mask[(g.mask.length - 1) / 2] = 0;
  const wind = createWind(g, turbulent);
  for (const x of [0, 161, NaN]) assert.throws(() => wind.sample({ x, y: 0, z: 12 }), RangeError);
  const arrows = windArrows(g, wind, 0);
  assert.ok(arrows.length && arrows.every(p => surface(g, p.x, p.y)));
  assert.throws(() => windArrows(g, wind, 0, { spacing: 0.001 }), RangeError);
  assert.throws(() => treePoints(() => 0, { radius: Infinity }), RangeError);
});

test('耦合起吊逐步对照，插入箭头采样不改变机体、载荷、索节点或峰值', async () => {
  const { createCoupledFlight } = await import('../web/core/coupled.mjs');
  const g = buildTerrain(mountain(), [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 80, y: 0 }]);
  const wind = createWind(g, turbulent);
  const plain = createCoupledFlight(g, turbulent), visible = createCoupledFlight(g, turbulent);
  let frame;
  for (let i = 0; i < 120; i++) {
    frame = visible.step({ up: 1 });
    assert.equal(frame.error, '');
    windArrows(g, wind, frame.time, { center: frame.drone, radius: 60 });
    assert.deepEqual(frame.wind, wind.sample(frame.drone, frame.time));
    assert.deepEqual(frame, plain.step({ up: 1 }));
  }
  assert.ok(frame.clearance > 0);
});

if (process.env.WIND_BENCH === '1') test('3.6 km 合成 DEM 采样与点数据微基准', t => {
  const n = 121, heights = Float64Array.from({ length: n * n }, (_, k) =>
    3000 + 30 * Math.sin(k % n * 0.25) + 20 * Math.cos(Math.floor(k / n) * 0.4));
  const g = { n, step: 30, heights, mask: new Uint8Array(n * n).fill(1) };
  const wind = createWind(g, turbulent);
  function measure(name, count, fn) {
    const run = () => {
      const start = performance.now();
      let sum = 0;
      for (let i = 0; i < count; i++) sum += fn(i);
      return { ms: performance.now() - start, sum };
    };
    const warmup = run(), times = [];
    for (let i = 0; i < 3; i++) {
      const batch = run();
      assert.ok(Number.isFinite(batch.sum));
      assert.equal(batch.sum, warmup.sum);
      times.push(batch.ms);
    }
    t.diagnostic(`${name} × ${count} 中位数 ${times.sort((a, b) => a - b)[1].toFixed(2)} ms`);
  }
  measure('sample', 1_000_000, i => {
    const v = wind.sample({ x: i % 3000 - 1500, y: i % 700 - 350, z: 3060 + i % 20 }, i / 120);
    return v.x + v.y + v.z + v.rho;
  });
  measure('windArrows', 1000, i => windArrows(g, wind, i / 30).length);
  measure('treePoints', 100, () => treePoints(g).length);
});
