import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bottomTension, createSampleClock, pendulumPeriod, projectRope,
  retension, runBenchmarks, windSpeed,
} from '../web/core/physics.mjs';

function near(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${label} 实测 ${actual}，预期 ${expected} ± ${tolerance}`);
}

const load = { mass: 20, length: 3 };
const pair = { a: 0, b: 2, invA: 1, invB: 1, length: 1, dt: 0.01 };

test('静载反力在不同步长下均为 196.2 N，固定端不动', () => {
  for (const dt of [1 / 60, 1 / 120, 1 / 240]) {
    const state = projectRope({
      a: 0, b: -3 - 9.81 * dt ** 2, length: 3, invA: 0, invB: 1 / 20, dt,
    });
    assert.equal(state.a, 0);
    near(state.b, -3, 1e-12, `dt=${dt} 载荷位置`);
    near(state.tension, 196.2, 1e-8, `dt=${dt} 张力`);
  }
});

test('最低点向心项区分固定吊点与总悬停推力下的两体耦合', () => {
  const coupled = { ...load, bodyMass: 35 };
  near(bottomTension(coupled), 196.2, 1e-10, '两体静载');
  near(bottomTension({ ...load, omegaX: 1 }), 256.2, 1e-10, '固定吊点');
  for (const [omegaX, omegaY] of [[1, 0], [0, -1], [-0.6, 0.8]]) {
    const tension = bottomTension({ ...coupled, omegaX, omegaY });
    near(tension, 234.38, 0.005, `角速度 (${omegaX}, ${omegaY})`);
    const bodyUp = (55 * 9.81 - tension) / 35 - 9.81;
    const loadUp = tension / 20 - 9.81;
    near(loadUp - bodyUp, 3, 1e-10, '两端相对向心加速度');
  }
});

test('固定吊点小摆满足 2% 周期误差，周期随绳长平方根变化', () => {
  const period = pendulumPeriod({ length: 3 });
  near(period, 3.475, 3.475 * 0.02, '3 m 索');
  near(pendulumPeriod({ length: 12 }), 2 * period, 0.001, '12 m 索');
  assert.ok(pendulumPeriod({ length: 3, angle: Math.PI / 3 }) > 1.05 * period,
    '非线性摆在大角度下周期应延长');
});

test('同一子步反复投影保留累计乘子，既不重复修正也不清空反力', () => {
  const first = projectRope(pair);
  assert.deepEqual(first, { a: 0.5, b: 1.5, lambda: 0.5, tension: 5000 });
  let state = first;
  for (let i = 2; i <= 8; i++) {
    state = projectRope({ ...pair, ...state });
    assert.deepEqual(state, first, `第 ${i} 轮`);
  }
});

test('单侧约束允许乘子回退和完全释放，松绳不产生推力', () => {
  const slack = projectRope({ ...pair, b: 0.75 });
  assert.deepEqual(slack, { a: 0, b: 0.75, lambda: 0, tension: 0 });
  const partial = projectRope({ ...pair, a: 0.5, b: 1, lambda: 0.5 });
  assert.deepEqual(partial, { a: 0.25, b: 1.25, lambda: 0.25, tension: 2500 });
  const released = projectRope({ ...pair, b: 0.25, lambda: 0.25 });
  assert.deepEqual(released, { a: -0.25, b: 0.5, lambda: 0, tension: 0 });
});

test('重张紧定位到步内事件，冲量等于自由落体碰前动量', () => {
  for (const [mass, slack, dt] of [[20, 0.2, 1 / 120], [5, 0.01, 0.1], [8, 1.2, 0.03]]) {
    const hit = retension({ mass, slack, dt });
    const label = `m=${mass}, slack=${slack}, dt=${dt}`;
    near(hit.time, Math.sqrt(2 * slack / 9.81), 1e-12, `${label} 重张紧时刻`);
    near(hit.impulse ** 2 / (2 * mass), mass * 9.81 * slack, 1e-9, `${label} 碰前动能`);
    near(hit.meanImpactForce * dt, hit.impulse, 1e-10, `${label} 步内冲量`);
  }
});

test('连续两次减半步长，冲量和命中时间稳定，步内平均冲击力翻倍', () => {
  let previous;
  for (const hz of [60, 120, 240]) {
    const hit = retension({ mass: 20, slack: 0.2, dt: 1 / hz });
    near(hit.impulse, 39.618, 0.0005, `${hz} Hz 冲量`);
    if (previous) {
      near(hit.time, previous.time, 1e-12, `${hz} Hz 时刻`);
      near(hit.impulse, previous.impulse, 1e-10, `${hz} Hz 冲量`);
      near(hit.meanImpactForce / previous.meanImpactForce, 2, 1e-10, `${hz} Hz 倍率`);
    }
    previous = hit;
  }
});

test('风廓线只取离地高度，整体抬升 3000 m 后参考风速和切变不变', () => {
  for (const groundZ of [0, 3000]) {
    const speed = (h, referenceSpeed = 5) => windSpeed({ z: groundZ + h, groundZ, referenceSpeed });
    assert.equal(speed(10), 5);
    near(speed(20), 5 * 2 ** 0.2, 1e-12, `地面高程 ${groundZ} m`);
    assert.equal(speed(20, 0), 0);
    assert.equal(speed(0), 0);
    assert.equal(speed(-1), 0);
  }
});

test('暂停 10 s 时冻结时钟和采样，恢复时保留相位且不补采', () => {
  const samples = [];
  const clock = createSampleClock({ onSample: (tick, time) => samples.push([tick, time]) });
  for (let i = 0; i < 119; i++) clock.step();
  assert.equal(samples.length, 29);
  for (let i = 0; i < 1200; i++) clock.step(true);
  assert.equal(clock.tick, 119);
  assert.equal(samples.length, 29);
  clock.step();
  assert.deepEqual(samples.at(-1), [120, 1]);
  for (let i = 0; i < 1200; i++) clock.step(true);
  assert.equal(clock.tick, 120);
  assert.equal(samples.length, 30);
  for (let i = 0; i < 4; i++) clock.step();
  assert.deepEqual(samples.at(-1), [124, 31 / 30]);
  assert.equal(samples.length, 31);
});

test('拒绝无效步长、无活动端的投影和不兼容的时钟频率', () => {
  assert.throws(() => retension({ mass: 20, slack: 0.2, dt: 0 }), RangeError);
  assert.throws(() => pendulumPeriod({ length: 3, dt: NaN }), RangeError);
  assert.throws(() => projectRope({ ...pair, invA: 0, invB: 0 }), RangeError);
  assert.throws(() => createSampleClock({ hz: 120, sampleHz: 29 }), RangeError);
});

test('中文基准接口同步、可复现，每次调用返回独立的简短结果', () => {
  const rows = runBenchmarks();
  assert.ok(Array.isArray(rows));
  assert.deepEqual(rows.map(row => row.id), [
    'static', 'bottom', 'symmetry', 'period', 'multiplier', 'impulse', 'step', 'wind', 'pause',
  ]);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['detail', 'expected', 'id', 'pass', 'title', 'unit', 'value']);
    assert.match(row.title, /\p{Script=Han}/u);
    assert.match(row.detail, /^[^。！？]+。$/u);
    assert.ok(row.unit.length > 0);
    for (const text of [row.value, row.expected]) {
      assert.equal(typeof text, 'string');
      assert.match(text, /^\d+(\.\d+)?$/);
      assert.ok(text.length <= 12);
    }
    assert.equal(row.pass, true, JSON.stringify(row));
  }
  const again = runBenchmarks();
  assert.deepEqual(again, rows);
  assert.notEqual(again[0], rows[0]);
});
