// SI units. All controller settings are simulation assumptions, including FC100.
// See README.md for model limits.
const baselineControl = {
  forceTau: 0.09, biasTau: 4, momentTau: 0.12,
  maxThrust: 2050, thrustTau: 0.045, maxTorque: 250, torqueTau: 0.024,
  tiltKp: 1500, tiltKd: 212, yawKp: 640, yawKd: 190,
  yawRate: Math.PI / 2, attiTilt: 15 * Math.PI / 180, gpsSlope: 0.47,
  climbSpeed: 3, descentSpeed: 3, heightGain: 1.6, holdVerticalSpeed: 1,
  verticalGain: 5, verticalAccel: 3.5, verticalDeadband: 0.06,
  speed: 5, positionGain: 0.6, holdSpeed: 3, captureSpeed: 0.3,
  velocityGain: 2.4, horizontalAccel: 2.5,
  swingForceGain: 0.04, swingVelocityGain: 0.6, swingAccel: 3,
  minVerticalForce: 500, minUpProjection: 0.65,
};

const profiles = [
  {
    id: 'fc100', label: 'DJI FC100 双电吊运（研究模型）', version: 1,
    source: 'DJI CN v1.2 (2026.06) E2MTR/E2MTR-100A + A2EDL-100A 双电，p.32/34/50，动力学与飞控为研究模型假设',
    mass: 94, massLimits: [[0, 149.9], [4000, 140], [4500, 135]],
    inertia: [9, 9, 16], footprint: [2, 2], dragArea: 0.9, hookMass: 1.5,
    control: baselineControl,
  },
  {
    id: 'quad35', label: '35 kg 四旋翼（研究对照）', version: 1,
    source: 'Research comparison profile; illustrative and uncalibrated',
    mass: 35, massLimits: [[0, 70], [4500, 70]],
    inertia: [0.8, 0.8, 1.5], footprint: [1.1, 1.1], dragArea: 1.959, hookMass: 1.5,
    control: {
      ...baselineControl, maxThrust: 1200, maxTorque: 80, thrustTau: 0.02, torqueTau: 0.02,
      // Match the baseline unsaturated PD response per unit of principal inertia.
      tiltKp: baselineControl.tiltKp * 0.8 / 9, tiltKd: baselineControl.tiltKd * 0.8 / 9,
      yawKp: baselineControl.yawKp * 1.5 / 16, yawKd: baselineControl.yawKd * 1.5 / 16,
      minVerticalForce: baselineControl.minVerticalForce * 35 / 94,
    },
  },
];

export const aircraftProfiles = profiles.map(({ id, label }) => ({ id, label }));

const positive = x => Number.isFinite(x) && x > 0;
const text = s => typeof s === 'string' && s.trim().length > 0;
const controlKeys = Object.keys(baselineControl);

function dimensions(values, size) {
  if (!Array.isArray(values) || values.length !== size) throw RangeError('无效机型数组长度');
  const copy = [...values];
  if (!copy.every(positive)) throw RangeError('无效机型惯量或外廓');
  return copy;
}

// Validate only the mass inputs on the per-step checkMass path.
export function validateMassModel(a) {
  if (!positive(a?.mass) || !Number.isFinite(a.hookMass) || a.hookMass < 0 ||
      !Array.isArray(a.massLimits) || a.massLimits.length < 2) throw RangeError('无效机型质量参数');
  let last = -Infinity;
  for (const row of a.massLimits) {
    if (!Array.isArray(row) || row.length !== 2 || !Number.isFinite(row[0]) ||
        row[0] <= last || !positive(row[1])) throw RangeError('无效海拔质量表');
    last = row[0];
  }
}

/** Return a detached JSON snapshot. Saved values never inherit newer defaults by id. */
export function aircraftProfile(input = 'fc100') {
  const a = typeof input === 'string' ? profiles.find(p => p.id === input.toLowerCase()) : input;
  if (!a || !text(a.id) || !text(a.label) || !text(a.source) || a.version !== 1 || !positive(a.dragArea))
    throw RangeError('未知机型或无效机型快照');
  validateMassModel(a);
  const control = {};
  for (const key of controlKeys) {
    if (!positive(a.control?.[key])) throw RangeError(`无效飞控参数 ${key}`);
    control[key] = a.control[key];
  }
  if (control.attiTilt >= Math.PI / 2 || control.minUpProjection > 1)
    throw RangeError('无效飞控倾角或垂直投影');
  return {
    id: a.id, label: a.label, version: a.version, source: a.source,
    mass: a.mass, massLimits: a.massLimits.map(row => [...row]),
    inertia: dimensions(a.inertia, 3), footprint: dimensions(a.footprint, 2),
    dragArea: a.dragArea, hookMass: a.hookMass, control,
  };
}
