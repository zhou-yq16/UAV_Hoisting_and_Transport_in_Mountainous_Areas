// Independent physics benchmarks. SI units, radians, massless cable and hook.
const G = 9.81;

function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} 必须为有限正数`);
}

// 最低点，索竖直。默认固定吊点，有限机体质量时施加系统总重对应的悬停推力。
export function bottomTension({ mass, length, bodyMass = Infinity, omegaX = 0, omegaY = 0 }) {
  positive(mass, 'mass');
  positive(length, 'length');
  if (bodyMass !== Infinity) positive(bodyMass, 'bodyMass');
  // 两端相对向心加速度由附加张力共同提供。
  const reducedMass = 1 / (1 / mass + 1 / bodyMass);
  return mass * G + reducedMass * length * (omegaX ** 2 + omegaY ** 2);
}

// 从正角度静止释放，以速度 Verlet 积分，测量两次同向过零的时间差。
export function pendulumPeriod({ length, angle = Math.PI / 180, dt = 1 / 120 }) {
  positive(length, 'length');
  positive(angle, 'angle');
  positive(dt, 'dt');
  if (angle >= Math.PI / 2) throw new RangeError('初始摆角必须小于 π/2');
  const acceleration = theta => -G / length * Math.sin(theta);
  let theta = angle;
  let omega = 0;
  let first;
  for (let step = 0; step < 100_000; step++) {
    const previous = theta;
    omega += acceleration(theta) * dt / 2;
    theta += omega * dt;
    omega += acceleration(theta) * dt / 2;
    if (previous > 0 && theta <= 0) {
      const crossing = (step + previous / (previous - theta)) * dt;
      if (first !== undefined) return crossing - first;
      first = crossing;
    }
  }
  throw new RangeError('步数上限内未测得完整周期');
}

// 一维定长索的一轮位置投影。a、b 为预测位置，逆质量为零表示固定端。
// 同一子步继承 lambda，新子步从零开始。只把累计乘子的增量施加到位置。
export function projectRope({ a, b, length, invA, invB, dt, lambda = 0 }) {
  positive(dt, 'dt');
  positive(length, 'length');
  positive(invA + invB, '逆质量之和');
  if (invA < 0 || invB < 0 || lambda < 0) throw new RangeError('逆质量与乘子不能为负');
  const gap = Math.abs(b - a) - length;
  const next = Math.max(0, lambda + gap / (invA + invB));
  const correction = Math.sign(b - a) * (next - lambda);
  return {
    a: a + invA * correction,
    b: b - invB * correction,
    lambda: next,
    tension: next / dt ** 2,
  };
}

// 固定吊点下竖直松绳，从静止自由落体，首次拉直时完全非弹性捕获。
export function retension({ mass, slack, dt }) {
  positive(mass, 'mass');
  positive(slack, 'slack');
  positive(dt, 'dt');
  let remaining = slack;
  let speed = 0;
  for (let step = 0; step < 100_000; step++) {
    const distance = speed * dt + G * dt ** 2 / 2;
    if (distance >= remaining) {
      // 在命中子步内求根，避免把整步末速度当作碰前速度。
      const offset = 2 * remaining / (speed + Math.sqrt(speed ** 2 + 2 * G * remaining));
      const impulse = mass * (speed + G * offset);
      return { time: step * dt + offset, impulse, meanImpactForce: impulse / dt };
    }
    remaining -= distance;
    speed += G * dt;
  }
  throw new RangeError('步数上限内未发生重张紧');
}

// 平地幂律廓线。z 与 groundZ 使用同一高程基准。
export function windSpeed({ z, groundZ, referenceSpeed, referenceHeight = 10, exponent = 0.2 }) {
  positive(referenceHeight, 'referenceHeight');
  const height = Math.max(0, z - groundZ);
  return height === 0 ? 0 : referenceSpeed * (height / referenceHeight) ** exponent;
}

// 一次 step 对应一个物理主步，采样时刻由整数 tick 唯一确定。
export function createSampleClock({ hz = 120, sampleHz = 30, onSample }) {
  if (!Number.isSafeInteger(hz) || !Number.isSafeInteger(sampleHz) ||
      hz <= 0 || sampleHz <= 0 || hz % sampleHz !== 0) {
    throw new RangeError('物理频率与采样频率须为正整数，且前者为后者的整倍数');
  }
  if (typeof onSample !== 'function') throw new TypeError('onSample 必须为函数');
  const stride = hz / sampleHz;
  let tick = 0;
  return {
    get tick() { return tick; },
    step(paused = false) {
      if (paused) return;
      tick++;
      if (tick % stride === 0) onSample(tick, tick / hz);
    },
  };
}

function row(id, title, actual, target, unit, digits, tolerance, detail, checksPassed = true) {
  return {
    id, title, value: actual.toFixed(digits), expected: target.toFixed(digits), unit,
    pass: checksPassed && Math.abs(actual - target) <= tolerance, detail,
  };
}

/** 同步返回独立的中文界面数据，判定使用舍入前的数值。 */
export function runBenchmarks() {
  const dt = 1 / 120;
  const load = { mass: 20, length: 3 };
  // 半隐式 Euler 的自由预测位置，再施加固定端约束。
  const resting = projectRope({
    a: 0, b: load.length + G * dt ** 2, length: load.length, invA: 0, invB: 1 / load.mass, dt,
  });
  const coupled = { ...load, bodyMass: 35 };
  const bottom = bottomTension({ ...coupled, omegaX: 1 });
  const orthogonal = bottomTension({ ...coupled, omegaY: 1 });
  const period = pendulumPeriod({ length: load.length, dt });
  const linearPeriod = 2 * Math.PI * Math.sqrt(load.length / G);

  const pair = { a: 0, b: 2, length: 1, invA: 1, invB: 1, dt: 0.01 };
  const first = projectRope(pair);
  const second = projectRope({ ...pair, ...first });

  const impacts = [60, 120, 240].map(hz => retension({ mass: 20, slack: 0.2, dt: 1 / hz }));
  const forceRatios = impacts.slice(1).map((hit, i) => hit.meanImpactForce / impacts[i].meanImpactForce);
  const worstRatio = forceRatios.reduce((a, b) => Math.abs(a - 2) > Math.abs(b - 2) ? a : b);
  const impulseTarget = 20 * Math.sqrt(2 * G * 0.2);
  const wind = { referenceSpeed: 5, referenceHeight: 10, exponent: 0.2 };
  const low = windSpeed({ ...wind, z: 10, groundZ: 0 });
  const high = windSpeed({ ...wind, z: 3010, groundZ: 3000 });

  let samples = 0;
  const clock = createSampleClock({ onSample: () => samples++ });
  for (let i = 0; i < 120; i++) clock.step();
  const beforePause = samples;
  for (let i = 0; i < 1200; i++) clock.step(true);

  return [
    row('static', '静载张力', resting.tension, 196.2, 'N', 2, 196.2 * 0.02,
      '20 kg 载荷静悬于固定吊点，约束反力应与重力平衡。'),
    row('bottom', '最低点张力', bottom, 234.38, 'N', 2, 0.005,
      '35 kg 机体施加总悬停推力，20 kg 载荷以 1 rad/s 经过 3 m 索的最低点。'),
    row('symmetry', '双轴张力差', Math.abs(bottom - orthogonal), 0, 'N', 2, 1e-9,
      '最低点角速度从横轴换到纵轴，张力应保持不变。'),
    row('period', '固定吊点小摆周期', period, linearPeriod, 's', 4, linearPeriod * 0.02,
      '3 m 索从 1° 静止释放，两次同向过零的间隔应在小角度理论值的 2% 以内。'),
    row('multiplier', '单侧约束反力', second.tension, 5000, 'N', 0, 1e-8,
      '两个 1 kg 质点经首轮投影后，第二轮应保留累计乘子对应的反力。'),
    row('impulse', '松绳重张紧冲量', impacts[1].impulse, impulseTarget, 'N·s', 3, 1e-9,
      '20 kg 载荷自由下落 0.2 m，定长索拉直时消除全部径向速度。'),
    row('step', '步长减半平均力倍率', worstRatio, 2, '倍', 2, 1e-9,
      '60、120、240 Hz 下冲量不变，冲量折算的步内平均力逐次翻倍，不能用作实物峰值。',
      impacts.every(hit => Math.abs(hit.impulse - impulseTarget) <= 1e-9)),
    row('wind', '同离地高度风速', high, low, 'm/s', 2, 1e-9,
      '地面和测点同时抬升 3000 m，离地 10 m 的风速应保持 5 m/s。', low === 5),
    row('pause', '暂停新增采样', samples - beforePause, 0, '点', 0, 0,
      '按 120 Hz 推进并以 30 Hz 采样，暂停 10 s 期间应冻结物理时钟。',
      beforePause === 30 && clock.tick === 120),
  ];
}
