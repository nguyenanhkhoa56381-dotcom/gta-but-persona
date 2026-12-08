// Gait maths for the player rig (no three.js here so it can be unit-tested in Node).
//
// Conventions: every angle is a *forward-positive swing in the sagittal plane*, in radians.
//   hip   : thigh absolute pitch (forward positive)
//   knee  : knee flexion (shank swings backwards, always >= 0)
//   foot  : absolute foot pitch, toes-up positive (negative = heel raised)
// g is the gait phase of ONE leg, 0..1, with 0 = heel strike. The other leg runs at g + 0.5.

const TAU = Math.PI * 2;

// Anchor gaits blended by ground speed (m/s): slow walk, jog, sprint.
// The game's "walk" is 4.5 m/s and "run" 7.4 m/s, so those two land on the jog / sprint anchors.
const ANCHORS = [
  { v: 0.0,  plant: 1.0,  kneeBase: 0.04, bobScale: 1.0,  stanceCenter: 0.10, stanceWidth: 0.075, hipMean: 0.08, hipAmp: 0.22, hipShift: 0.00, kneeStance: 0.10, kneePeak: 0.70, kneeCenter: 0.72, kneeWidth: 0.14, duty: 0.66, lean: 0.00, twist: 0.04, armAmp: 0.10, elbowBase: 0.16, elbowSwing: 0.06, elbowLag: 0.12, flight: 0.00, toeOff: 0.35, strike: 0.20, pelvisRoll: 0.02 },
  { v: 1.5,  plant: 1.0,  kneeBase: 0.06, bobScale: 0.95, stanceCenter: 0.10, stanceWidth: 0.075, hipMean: 0.10, hipAmp: 0.34, hipShift: 0.00, kneeStance: 0.14, kneePeak: 0.95, kneeCenter: 0.72, kneeWidth: 0.14, duty: 0.62, lean: 0.04, twist: 0.08, armAmp: 0.24, elbowBase: 0.20, elbowSwing: 0.10, elbowLag: 0.15, flight: 0.00, toeOff: 0.50, strike: 0.30, pelvisRoll: 0.03 },
  // calm walk (the game's "walk" is 2.9 m/s): short steps, arms hang low and swing a little
  { v: 2.9,  plant: 0.72, kneeBase: 0.10, bobScale: 0.9,  stanceCenter: 0.12, stanceWidth: 0.08,  hipMean: 0.13, hipAmp: 0.46, hipShift: 0.00, kneeStance: 0.20, kneePeak: 1.10, kneeCenter: 0.72, kneeWidth: 0.14, duty: 0.58, lean: 0.09, twist: 0.09, armAmp: 0.26, elbowBase: 0.30, elbowSwing: 0.12, elbowLag: 0.15, flight: 0.00, toeOff: 0.50, strike: 0.26, pelvisRoll: 0.04 },
  // run: long reaching stride, the rear leg is driven far behind the body, deep forward lean, arms pump high
  { v: 7.4,  plant: 0.95, kneeBase: 0.24, bobScale: 0.5,  stanceCenter: 0.17, stanceWidth: 0.12,  hipMean: 0.22, hipAmp: 0.90, hipShift: -0.05, kneeStance: 0.45, kneePeak: 2.2,  kneeCenter: 0.64, kneeWidth: 0.16, duty: 0.36, lean: 0.70, twist: 0.12, armAmp: 0.36, elbowBase: 1.55, elbowSwing: 0.16, elbowLag: 0.12, flight: 0.05, toeOff: 0.85, strike: 0.10, pelvisRoll: 0.04 },
  { v: 9.0,  plant: 0.95, kneeBase: 0.26, bobScale: 0.48, stanceCenter: 0.16, stanceWidth: 0.11,  hipMean: 0.24, hipAmp: 0.98, hipShift: -0.06, kneeStance: 0.50, kneePeak: 2.3,  kneeCenter: 0.63, kneeWidth: 0.16, duty: 0.33, lean: 0.74, twist: 0.13, armAmp: 0.40, elbowBase: 1.6,  elbowSwing: 0.16, elbowLag: 0.12, flight: 0.06, toeOff: 0.9,  strike: 0.08, pelvisRoll: 0.04 }
];
const KEYS = Object.keys(ANCHORS[0]).filter((key) => key !== 'v');

export function makeGaitParams() {
  const params = {};
  for (const key of KEYS) params[key] = 0;
  return params;
}

// Fill `out` with the gait parameters for ground speed `speed`.
export function gaitParams(speed, out = makeGaitParams()) {
  const v = Math.max(0, speed);
  let i = 0;
  while (i < ANCHORS.length - 2 && v > ANCHORS[i + 1].v) i++;
  const a = ANCHORS[i];
  const b = ANCHORS[i + 1];
  const t = Math.min(1, Math.max(0, (v - a.v) / (b.v - a.v)));
  const eased = t * t * (3 - 2 * t) * 0.35 + t * 0.65;   // mostly linear, a touch of smoothing at the anchors
  for (const key of KEYS) out[key] = a[key] + (b[key] - a[key]) * eased;
  return out;
}

const wrap01 = (g) => g - Math.floor(g);
const gauss = (g, centre, width) => {
  let d = wrap01(g - centre + 0.5) - 0.5;      // shortest wrapped distance
  d /= width;
  return Math.exp(-d * d);
};
const smooth = (t) => t * t * (3 - 2 * t);

// piecewise cosine-eased interpolation through [time, value] keys (times ascending, 0..1)
function keyed(g, keys) {
  for (let i = 0; i < keys.length - 1; i++) {
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    if (g <= t1) return v0 + (v1 - v0) * smooth(Math.min(1, Math.max(0, (g - t0) / Math.max(1e-6, t1 - t0))));
  }
  return keys[keys.length - 1][1];
}

const footKeys = [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]];
// Writes hip / knee / foot / toe angles for phase g into `out`.
export function legAngles(g, p, out) {
  g = wrap01(g);
  const d = p.duty;
  out.hip = p.hipMean + p.hipAmp * Math.cos(TAU * (g - p.hipShift));
  out.knee = p.kneeBase + p.kneeStance * gauss(g, p.stanceCenter, p.stanceWidth) + p.kneePeak * gauss(g, p.kneeCenter, p.kneeWidth);
  const swing = 1 - d;
  footKeys[0][0] = 0;                        footKeys[0][1] = p.strike;
  footKeys[1][0] = 0.14 * d;                 footKeys[1][1] = 0;
  footKeys[2][0] = 0.6 * d;                  footKeys[2][1] = 0;
  footKeys[3][0] = d;                        footKeys[3][1] = -p.toeOff;
  footKeys[4][0] = d + swing * 0.38;         footKeys[4][1] = -p.toeOff * 0.55;
  footKeys[5][0] = d + swing * 0.8;          footKeys[5][1] = 0.02;
  footKeys[6][0] = 1;                        footKeys[6][1] = p.strike;
  out.foot = keyed(g, footKeys);
  // toes extend (bend up) during push-off, relax in swing
  out.toe = 0.7 * gauss(g, d * 0.92, 0.07) * Math.min(1, p.toeOff * 1.4);
  return out;
}

// Forward kinematics of one leg in the sagittal plane. Distances in metres.
//   dims: { thigh, shank, ankle (ankle height above the sole), heel, toe }
// Returns (via out) the ankle height below the hip joint, the z of the ground-contact point relative to the hip,
// and the height of the hip required for the lowest part of the foot to touch the ground.
export function legFK(angles, dims, out) {
  const thighAbs = angles.hip;
  const shankAbs = angles.hip - angles.knee;
  const ankleDown = dims.thigh * Math.cos(thighAbs) + dims.shank * Math.cos(shankAbs);
  const ankleZ = dims.thigh * Math.sin(thighAbs) + dims.shank * Math.sin(shankAbs);
  const alpha = angles.foot;
  const sa = Math.sin(alpha);
  const ca = Math.cos(alpha);
  const heelY = -dims.ankle * ca - dims.heel * sa;       // relative to the ankle (y up)
  const toeY = -dims.ankle * ca + dims.toe * sa;
  const heelZ = -dims.heel * ca + dims.ankle * sa;
  const toeZ = dims.toe * ca + dims.ankle * sa;
  const heelContact = heelY <= toeY;
  out.contactZ = ankleZ + (heelContact ? heelZ : toeZ);
  out.hipHeight = ankleDown - (heelContact ? heelY : toeY);   // hip height that puts the lowest point of the foot on the ground
  out.ankleZ = ankleZ;
  return out;
}


const solveAng = { hip: 0, knee: 0, foot: 0, toe: 0 };
const solveFK = { contactZ: 0, hipHeight: 0, ankleZ: 0 };
const endA = { hip: 0, knee: 0, foot: 0, toe: 0 };
const endB = { hip: 0, knee: 0, foot: 0, toe: 0 };
const endFkA = { contactZ: 0, hipHeight: 0, ankleZ: 0 };
const endFkB = { contactZ: 0, hipHeight: 0, ankleZ: 0 };

// Full leg pose for phase g. During stance the hip angle is solved so the contact point of the foot moves
// backwards at a constant rate relative to the hip, i.e. it stays still on the ground (no foot skating).
export function legPose(g, p, dims, out) {
  g = wrap01(g);
  legAngles(g, p, out);
  if (g >= p.duty) return out;
  legAngles(0, p, endA); legFK(endA, dims, endFkA);
  legAngles(p.duty, p, endB); legFK(endB, dims, endFkB);
  const wanted = endFkA.contactZ + (endFkB.contactZ - endFkA.contactZ) * (g / p.duty);
  let lo = out.hip - 0.7;
  let hi = out.hip + 0.7;
  solveAng.knee = out.knee; solveAng.foot = out.foot; solveAng.toe = out.toe;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) * 0.5;
    solveAng.hip = mid;
    legFK(solveAng, dims, solveFK);
    if (solveFK.contactZ < wanted) lo = mid; else hi = mid;
  }
  out.hip = (lo + hi) * 0.5;
  return out;
}

const fkA = { contactZ: 0, hipHeight: 0, ankleZ: 0 };
const fkB = { contactZ: 0, hipHeight: 0, ankleZ: 0 };
const angA = { hip: 0, knee: 0, foot: 0, toe: 0 };
const angB = { hip: 0, knee: 0, foot: 0, toe: 0 };

// Phase advance per second so the planted foot does not slide at ground speed `speed`.
export function phaseRate(p, dims, speed) {
  legAngles(0.0, p, angA);
  legFK(angA, dims, fkA);
  legAngles(p.duty, p, angB);
  legFK(angB, dims, fkB);
  const travel = Math.max(0.12, fkA.contactZ - fkB.contactZ);   // how far the planted foot slides back relative to the hip
  return Math.min(4.2, Math.max(0.35, p.duty * Math.max(speed, 0.2) * p.plant / travel));
}

const hA = { hip: 0, knee: 0, foot: 0, toe: 0 };
const hFk = { contactZ: 0, hipHeight: 0, ankleZ: 0 };
function hipHeightAt(g, p, dims) {
  legPose(g, p, dims, hA);
  legFK(hA, dims, hFk);
  return hFk.hipHeight;
}

// Raw hip height required for the stance foot to touch the ground (see below).
function rawPelvis(g, p, dims) {
  g = wrap01(g);
  const d = p.duty;
  if (d >= 0.5) return Math.max(hipHeightAt(g, p, dims), hipHeightAt(g + 0.5, p, dims));
  const gm = g % 0.5;
  if (gm <= d) return hipHeightAt(gm, p, dims);
  const s = (gm - d) / (0.5 - d);
  const h0 = hipHeightAt(d, p, dims);
  const h1 = hipHeightAt(0, p, dims);
  return h0 + (h1 - h0) * s + p.flight * 4 * s * (1 - s);
}

// Mid level of the hip height over one cycle (cached per speed bucket).
const statsCache = new Map();
export function pelvisMid(p, dims, speed) {
  const key = Math.round(speed * 8);
  let mid = statsCache.get(key);
  if (mid === undefined) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < 16; i++) {
      const h = rawPelvis(i / 16, p, dims);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    mid = (lo + hi) / 2;
    statsCache.set(key, mid);
    if (statsCache.size > 400) statsCache.clear();
  }
  return mid;
}

// Hip height above the ground for gait phase g (leg A; leg B runs at g + 0.5).
// Walking: as high as the highest leg requires (a swinging foot floats rather than sinks).
// Running: follows the stance leg and flies in a small arc between footfalls.
// The excursion around the mid level is scaled by bobScale: real runners bob far less than a rigid compass gait predicts.
export function pelvisHeight(g, p, dims, mid) {
  const raw = rawPelvis(g, p, dims);
  return mid + (raw - mid) * p.bobScale;
}
