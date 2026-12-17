import { aircraftProfile } from './aircraft.mjs';
import { add, sub, mul, vec, cross, norm, limit, rotate, UP } from './rigid.mjs';

const clamp = (x, bound) => Math.max(-bound, Math.min(bound, x));
const axis = x => Number.isFinite(x) ? clamp(x, 1) : 0;
const horizontal = a => vec(a.x, a.y);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const lag = (a, b, amount) => add(a, mul(sub(b,a), amount));

export function createController(body, initialMode, aircraft) {
  const { control: cfg } = aircraftProfile(aircraft);
  const { mass } = body;
  const fc = { mode: initialMode, thrust: mass * 9.81, torque: vec(), yaw: 0 };
  let targetYaw = 0, hold = body.p, height = body.p.z, reaction = vec(), moment = vec(), bias = vec();
  fc.measure = (dt, force, torque) => {
    // Use only previous, filtered attachment loads in the feedback path.
    reaction = lag(reaction, force, dt / (cfg.forceTau + dt));
    bias = lag(bias, reaction, dt / (cfg.biasTau + dt));
    moment = lag(moment, torque, dt / (cfg.momentTau + dt));
    const nose = rotate(body.q, vec(0,1));
    fc.yaw += wrap(Math.atan2(nose.x, nose.y) - fc.yaw);
  };
  fc.update = (dt, input, drag, loadVelocity, suspended) => {
    const { p, v, omega, q } = body;
    if ((input.mode === 'atti' || input.mode === 'gps') && input.mode !== fc.mode) {
      fc.mode = input.mode;
      hold = p;
    }
    const up = axis(input.up), yawRate = axis(input.yaw) * cfg.yawRate;
    targetYaw += yawRate * dt;
    const f = axis(input.forward), r = axis(input.right), c = Math.cos(fc.yaw), s = Math.sin(fc.yaw);
    const stick = limit(vec(r*c + f*s, f*c - r*s), 1);
    const zAxis = rotate(q, UP);
    if (up || (height === null && Math.abs(v.z) > cfg.verticalDeadband)) height = null;
    else if (height === null) height = p.z;
    const vz = up ? up * (up > 0 ? cfg.climbSpeed : cfg.descentSpeed)
      : height === null ? 0 : clamp(cfg.heightGain*(height-p.z), cfg.holdVerticalSpeed);
    const vertical = mass * (9.81 + clamp(cfg.verticalGain*(vz-v.z), cfg.verticalAccel)) - reaction.z - drag.z;
    const thrust = Math.max(0, Math.min(cfg.maxThrust, vertical / Math.max(cfg.minUpProjection, zAxis.z)));
    fc.thrust += (thrust - fc.thrust) * dt / (cfg.thrustTau + dt);

    let desired;
    if (fc.mode === 'atti') {
      desired = mul(stick, Math.tan(cfg.attiTilt));
    } else {
      if (f || r) hold = null;
      else if (!hold && norm(horizontal(v)) < cfg.captureSpeed) hold = p;
      const target = hold ? limit(mul(horizontal(sub(hold,p)), cfg.positionGain), cfg.holdSpeed)
        : mul(stick, cfg.speed);
      let accel = limit(mul(sub(target, horizontal(v)), cfg.velocityGain), cfg.horizontalAccel);
      // Moving the suspension towards a swinging load damps relative motion.
      if (suspended) {
        const dynamic = mul(horizontal(sub(reaction,bias)), cfg.swingForceGain);
        accel = add(accel, limit(add(dynamic, mul(horizontal(sub(loadVelocity,v)), cfg.swingVelocityGain)), cfg.swingAccel));
      }
      const force = sub(mul(accel, mass), horizontal(add(drag, reaction)));
      desired = limit(mul(force, 1 / Math.max(cfg.minVerticalForce, vertical)), cfg.gpsSlope);
    }
    desired.z = 1;
    const tilt = cross(zAxis, mul(desired, 1/norm(desired)));
    const torque = vec(cfg.tiltKp*tilt.x - cfg.tiltKd*omega.x, cfg.tiltKp*tilt.y - cfg.tiltKd*omega.y,
      -cfg.yawKp*wrap(targetYaw - fc.yaw) - cfg.yawKd*(omega.z + yawRate));
    const command = limit(sub(torque, moment), cfg.maxTorque);
    fc.torque = lag(fc.torque, command, dt / (cfg.torqueTau + dt));
    return mul(zAxis, fc.thrust);
  };
  return fc;
}
