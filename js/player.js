import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { sfx } from './audio.js?v=2';
import { gaitParams, makeGaitParams, legPose, legFK, phaseRate, pelvisMid, pelvisHeight } from './gait.js';

const clamp = THREE.MathUtils.clamp;
const smoothstep = THREE.MathUtils.smoothstep;
const TAU = Math.PI * 2;
export const MODEL_YAW_OFFSET = 0;

// Arm angles that put the Evoker's muzzle against the right temple (found by a numeric search, see the Evoker pose).
export const EVOKER_POSE = { swing: 1.08, drop: 0.83, flex: 0.35, bendZ: 2.2, handX: -0.06, handY: 0.65, handZ: 0.0, roll: 0.35 };

const BONE_NAMES = {
  hips: 'hips', spine: 'spine', chest: 'chest', neck: 'neck', head: 'head',
  leftShoulder: 'leftshoulder', rightShoulder: 'rightshoulder',
  leftArm: 'leftarm', rightArm: 'rightarm',
  leftForeArm: 'leftforearm', rightForeArm: 'rightforearm',
  leftHand: 'lefthand', rightHand: 'righthand',
  leftLeg: 'leftupleg', rightLeg: 'rightupleg',
  leftLowerLeg: 'leftleg', rightLowerLeg: 'rightleg',
  leftFoot: 'leftfoot', rightFoot: 'rightfoot',
  leftToe: 'lefttoebase', rightToe: 'righttoebase'
};
const BONE_FALLBACK = {
  hips: /hips|pelvis/i, spine: /spine(1|_01)?$/i, chest: /chest|spine2|spine_02/i, neck: /neck$/i, head: /head$/i,
  leftShoulder: /leftshoulder|shoulder_l|clavicle_l/i, rightShoulder: /rightshoulder|shoulder_r|clavicle_r/i,
  leftArm: /leftarm|leftupperarm|upperarm_l/i, rightArm: /rightarm|rightupperarm|upperarm_r/i,
  leftForeArm: /leftforearm|leftlowerarm|lowerarm_l/i, rightForeArm: /rightforearm|rightlowerarm|lowerarm_r/i,
  leftHand: /lefthand$|hand_l$/i, rightHand: /righthand$|hand_r$/i,
  leftLeg: /leftupleg|leftthigh|thigh_l/i, rightLeg: /rightupleg|rightthigh|thigh_r/i,
  leftLowerLeg: /leftleg$|leftcalf|lowerleg_l/i, rightLowerLeg: /rightleg$|rightcalf|lowerleg_r/i,
  leftFoot: /leftfoot|foot_l/i, rightFoot: /rightfoot|foot_r/i,
  leftToe: /lefttoebase|toe_l/i, rightToe: /righttoebase|toe_r/i
};
const KEYS = Object.keys(BONE_NAMES);
const IDX = Object.fromEntries(KEYS.map((key, index) => [key, index]));
const UPPER = new Set(['spine', 'chest', 'neck', 'head', 'leftShoulder', 'rightShoulder', 'leftArm', 'rightArm', 'leftForeArm', 'rightForeArm', 'leftHand', 'rightHand']);
const UPPER_MASK = KEYS.map((key) => (UPPER.has(key) ? 1 : 0));
const FULL_MASK = KEYS.map(() => 1);

// A pose = one rotation (about the MODEL's X, Y, Z axes, applied as Rx*Ry*Rz) per bone.
class Pose {
  constructor() { this.a = new Float32Array(KEYS.length * 3); }
  clear() { this.a.fill(0); return this; }
  set(key, x = 0, y = 0, z = 0) {
    const i = IDX[key] * 3;
    this.a[i] = x; this.a[i + 1] = y; this.a[i + 2] = z;
  }
  copy(other) { this.a.set(other.a); return this; }
}

/**
 * Procedural, rig-agnostic animation.
 *
 *  - Rotations are authored in model space (X = side, Y = up, Z = forward), then converted into each bone's parent
 *    space, so the FBX's oddly rotated shoulder / hip bone axes no longer matter.
 *  - Legs come from gait.js: hip / knee / ankle curves tuned by speed, with the stance foot solved to stay planted,
 *    and the pelvis height derived from leg forward-kinematics so feet meet the ground instead of skating.
 *  - Arms have two joints (shoulder + elbow) plus a wrist, and the forearm / hand lag behind the upper arm.
 *  - Poses (idle / gait / air / drive) are blended by weights; overlays (cast, fire, dash, hit) sit on top.
 */
export class AnimationController {
  constructor(model, clips = [], fallbackParts = null, hooks = {}) {
    this.model = model;
    this.modelBaseY = model.position.y;
    this.fallbackParts = fallbackParts;
    this.hooks = hooks;
    this.mixer = clips.length ? new THREE.AnimationMixer(model) : null;
    this.actions = new Map();
    this.activeAction = null;
    for (const clip of clips) this.actions.set(clip.name.toLowerCase(), this.mixer.clipAction(clip));
    this.state = 'idle';
    this.overlay = null;
    this.overlayWeight = 0;
    this.overlayTime = 0;
    this.firedEvoker = false;
    this.evokerFlash = 0;
    this.evoker = null;
    this.overlayMask = UPPER_MASK;
    this.clipWeight = 0.45;
    this.clock = 0;
    this.phase = 0;
    this.lastHalf = 0;
    this.landTimer = 0;
    this.landPower = 0;
    this.recoil = 0;
    this.wAir = 0;
    this.wDrive = 0;
    this.wGait = 0;
    this.airSide = 1;
    this.seatBlend = 0;
    this.pelvisY = 0;
    this.fwd = 1;
    this.leftX = 1;
    this.rest = new Map();
    this.params = makeGaitParams();
    this.legA = { hip: 0, knee: 0, foot: 0, toe: 0 };
    this.legB = { hip: 0, knee: 0, foot: 0, toe: 0 };
    this.fk = { contactZ: 0, hipHeight: 0, ankleZ: 0 };
    this.poses = { idle: new Pose(), gait: new Pose(), air: new Pose(), drive: new Pose(), overlay: new Pose(), final: new Pose() };
    this.euler = new THREE.Euler();
    this.twistEuler = new THREE.Euler();
    this.twistQ = new THREE.Quaternion();
    this.forearmRoll = { left: 0, right: 0 };
    this.curl = { left: 0.35, right: 0.35 };
    this.fingers = [];
    this.delta = new THREE.Quaternion();
    this.tmpQ = new THREE.Quaternion();
    this.worldQ = new Map();
    this.bones = fallbackParts ? {} : this.findBones(model);
    if (!fallbackParts) {
      this.collectFingers(model);
      this.captureRest();
      this.measureLegs();
      this.createEvoker();
    }
  }

  // The Evoker: a silver pistol with a long barrel and a drum, held in the right hand only while it is being used.
  createEvoker() {
    const hand = this.bones.rightHand;
    if (!hand) return;
    const rest = this.rest.get(hand);
    this.model.updateMatrixWorld(true);
    const scale = hand.getWorldScale(new THREE.Vector3()).x || 1;      // size of one bone unit in metres
    const silver = new THREE.MeshStandardMaterial({ color: 0xe3e9f0, metalness: 0.85, roughness: 0.22, emissive: 0x223a52, emissiveIntensity: 0.35 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x15191f, metalness: 0.4, roughness: 0.5 });
    const glowMaterial = new THREE.MeshBasicMaterial({ color: 0xb4f0ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const gun = new THREE.Group();                                   // built in metres, barrel along +Z, grip down -Y
    const part = (geometry, material, x, y, z, rx = 0) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.rotation.x = rx;
      mesh.castShadow = false;
      gun.add(mesh);
      return mesh;
    };
    part(new THREE.BoxGeometry(0.036, 0.05, 0.15), silver, 0, 0, 0.05);                       // frame
    part(new THREE.BoxGeometry(0.03, 0.1, 0.04), dark, 0, -0.07, -0.01, 0.18);                // grip
    part(new THREE.CylinderGeometry(0.019, 0.022, 0.15, 10), silver, 0, 0.004, 0.2, Math.PI / 2);   // barrel
    part(new THREE.CylinderGeometry(0.036, 0.036, 0.04, 12), silver, 0, 0, 0.115, Math.PI / 2);     // drum
    part(new THREE.TorusGeometry(0.027, 0.007, 6, 14), dark, 0, 0.004, 0.272).rotation.set(0, 0, 0);
    part(new THREE.BoxGeometry(0.006, 0.012, 0.03), dark, 0, 0.03, 0.12);                     // sight
    const muzzle = part(new THREE.SphereGeometry(0.035, 10, 8), glowMaterial, 0, 0.004, 0.3);
    gun.scale.setScalar(1 / scale);
    const restWorld = rest.parent.clone().multiply(rest.local);
    const inverse = restWorld.clone().invert();
    const holder = new THREE.Group();
    // aligned with the MODEL axes at the T-pose, then turned so the barrel points along the model's +Y; once the forearm
    // is folded up beside the head that is the direction of the temple
    holder.quaternion.copy(inverse).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
    const grip = new THREE.Vector3(-this.leftX * 0.07, -0.015, 0.0).applyQuaternion(inverse).divideScalar(scale);
    holder.position.copy(grip);
    holder.add(gun);
    holder.visible = false;
    hand.add(holder);
    this.evoker = { holder, muzzle, glowMaterial, gun };
  }

  collectFingers(model) {
    model.traverse((object) => {
      const match = /^(left|right)hand(index|middle|ring|pinky|thumb)([1-3])$/i.exec(object.name.replace(/^mixamorig[:_]?/i, ''));
      if (!match) return;
      this.fingers.push({ bone: object, side: match[1].toLowerCase() === 'left' ? 1 : -1, kind: match[2].toLowerCase(), joint: Number(match[3]) });
    });
  }

  findBones(model) {
    const bones = {};
    const byName = new Map();
    model.traverse((object) => {
      if (!object.isBone) return;
      const clean = object.name.replace(/^mixamorig[:_]?/i, '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
      if (!byName.has(clean)) byName.set(clean, object);
    });
    for (const [key, name] of Object.entries(BONE_NAMES)) bones[key] = byName.get(name) ?? null;
    for (const [key, pattern] of Object.entries(BONE_FALLBACK)) {
      if (bones[key]) continue;
      for (const [clean, object] of byName) {
        if (pattern.test(clean)) { bones[key] = object; break; }
      }
    }
    return bones;
  }

  // Rest orientation of every bone and of its parent, relative to the model root.
  captureRest() {
    this.model.updateMatrixWorld(true);
    const modelInverse = this.model.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const bone of [...Object.values(this.bones), ...this.fingers.map((f) => f.bone)]) {
      if (!bone || this.rest.has(bone)) continue;
      const parentWorld = bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
      const parentModel = modelInverse.clone().multiply(parentWorld);
      this.rest.set(bone, { local: bone.quaternion.clone(), parent: parentModel, parentInverse: parentModel.clone().invert() });
    }
    const toModel = (bone) => this.model.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
    const { leftFoot, leftToe, leftArm, rightArm } = this.bones;
    if (leftFoot && leftToe) this.fwd = toModel(leftToe).z - toModel(leftFoot).z >= 0 ? 1 : -1;
    if (leftArm && rightArm) this.leftX = toModel(leftArm).x - toModel(rightArm).x >= 0 ? 1 : -1;
  }

  // Real leg dimensions in metres, so strides and foot planting match this particular character.
  measureLegs() {
    const { leftLeg, leftLowerLeg, leftFoot, leftToe } = this.bones;
    this.dims = { thigh: 0.48, shank: 0.41, ankle: 0.112, heel: 0.085, toe: 0.14 };
    this.standHeight = 1.002;
    if (!(leftLeg && leftLowerLeg && leftFoot)) return;
    this.model.updateMatrixWorld(true);
    const a = leftLeg.getWorldPosition(new THREE.Vector3());
    const b = leftLowerLeg.getWorldPosition(new THREE.Vector3());
    const c = leftFoot.getWorldPosition(new THREE.Vector3());
    const groundY = this.model.parent ? this.model.parent.getWorldPosition(new THREE.Vector3()).y : 0;
    const thigh = a.distanceTo(b);
    const shank = b.distanceTo(c);
    const ankle = Math.max(0.05, c.y - groundY);
    const scale = (thigh + shank) / 0.89;
    this.dims = { thigh, shank, ankle, heel: 0.085 * scale, toe: 0.14 * scale };
    if (leftToe) { /* toe base is measured only for orientation; foot length is proportional */ }
    this.standHeight = thigh + shank + ankle;
  }

  setState(state, weight = 1) {
    if (state === 'jump' && this.state !== 'jump' && this.state !== 'fall') this.airSide = Math.random() < 0.5 ? 1 : -1;
    this.state = state;
    this.poseWeight = weight;
    const isOverlay = state === 'cast' || state === 'fire' || state === 'dash' || state === 'hit';
    if (isOverlay) this.setOverlay(state);
    else if (this.overlayLocked !== true) this.setOverlay(null);
    const key = [...this.actions.keys()].find((name) => name.includes(state));
    if (!key || !this.mixer) {
      if (this.activeAction) { this.activeAction.fadeOut(0.18); this.activeAction = null; }
      return;
    }
    const next = this.actions.get(key);
    if (this.activeAction !== next) {
      next.reset().fadeIn(0.2).play();
      this.activeAction?.fadeOut(0.2);
      this.activeAction = next;
    }
  }

  // Overlay states sit on top of locomotion. cast / fire only drive the upper body, dash / hit the whole body.
  setOverlay(name) {
    if (name !== this.overlay) {
      this.overlayTime = 0;
      if (name === 'evoker') this.firedEvoker = false;
    }
    this.overlay = name;
    this.overlayMask = name === 'dash' || name === 'hit' ? FULL_MASK : UPPER_MASK;
  }

  reset() {
    this.clock = 0;
    this.phase = 0;
    this.lastHalf = 0;
    this.landTimer = 0;
    this.recoil = 0;
    this.wAir = this.wDrive = this.wGait = 0;
    this.overlay = null;
    this.overlayWeight = 0;
    this.seatBlend = 0;
    this.pelvisY = 0;
    this.state = 'idle';
    this.mixer?.stopAllAction();
    this.activeAction = null;
    this.model.position.y = this.modelBaseY;
    this.update(0, 0);
  }

  playClip(name, weight = 0.45) {
    const key = [...this.actions.keys()].find((clipName) => clipName.includes(name.toLowerCase()));
    if (!key || !this.mixer) return false;
    this.clipWeight = clamp(weight, 0, 1);
    const next = this.actions.get(key);
    if (this.activeAction !== next) {
      next.reset().fadeIn(0.2).play();
      this.activeAction?.fadeOut(0.2);
      this.activeAction = next;
    }
    return true;
  }

  landImpact(strength = 0.5) {
    this.landTimer = 0.24;
    this.landPower = clamp(strength, 0.25, 1);
  }

  kick(amount = 1) {
    this.recoil = Math.max(this.recoil, amount);
  }

  // ---------------------------------------------------------------------------------------------
  // Rotation helpers. "swing" angles are forward-positive; convert them to rotations about model X.
  // ---------------------------------------------------------------------------------------------
  fw(a) { return -this.fwd * a; }        // limb hanging down swings forward by a
  lean(a) { return this.fwd * a; }       // body above the pivot leans forward by a

  // Leg from ABSOLUTE angles (hip = thigh pitch, knee flexion, foot pitch toes-up) given the pelvis tilt `tilt`.
  setLeg(pose, side, hip, knee, foot, toe, tilt, abduction = 0) {
    const s = side > 0 ? 'left' : 'right';
    pose.set(`${s}Leg`, this.fw(hip + tilt), 0, side * this.leftX * abduction);
    pose.set(`${s}LowerLeg`, this.lean(knee));
    pose.set(`${s}Foot`, this.fw(foot - hip + knee));
    pose.set(`${s}Toe`, this.fw(toe));
  }

  // Arm: two joints. `swing` = forward swing of the upper arm, `drop` = how far it hangs down from the T-pose,
  // `elbow` = elbow flexion, `wrist` = hand flexion, `roll` = upper-arm rotation about its own axis.
  setArm(pose, side, swing, drop, elbow, wrist, roll = 0, forearmRoll = 0) {
    const s = side > 0 ? 'left' : 'right';
    const sign = side * this.leftX;
    pose.set(`${s}Arm`, this.fw(swing), sign * roll, -sign * drop);
    pose.set(`${s}ForeArm`, this.fw(elbow), 0, 0);
    pose.set(`${s}Hand`, this.fw(wrist), 0, sign * 0.05);
    this.forearmRoll[s] = forearmRoll;
  }

  buildIdle(pose, t) {
    pose.clear();
    const lx = this.leftX;
    const bump = (x) => (x > 0 && x < 1 ? Math.pow(Math.sin(x * Math.PI), 2) : 0);      // smooth 0 -> 1 -> 0 pulse over x in (0,1)
    const breath = Math.sin(t * 1.55);
    // weight moves slowly from one leg to the other (about every 7 s), eased so it never looks mechanical
    const shift = Math.sin(t * 0.9) * (0.75 + 0.25 * Math.sin(t * 0.31));
    // a glance to the left or right every ~9 s, and a small shoulder roll every ~14 s
    const glanceCycle = t / 9;
    const glance = bump((glanceCycle % 1) * 2.4 - 0.2) * (Math.floor(glanceCycle) % 2 ? 1 : -1);
    const shrug = bump(((t / 14) % 1) * 3 - 1.2);
    const loadL = Math.max(0, shift);                    // weight on the left leg (+x side when leftX = 1)
    const loadR = Math.max(0, -shift);
    // hips drop on the unloaded side, spine and shoulders tilt the other way (S-curve)
    pose.set('hips', this.lean(0.015), -lx * shift * 0.08, -lx * shift * 0.06);
    pose.set('spine', this.lean(0.02 + breath * 0.008), lx * shift * 0.04 + glance * 0.04, lx * shift * 0.045);
    pose.set('chest', this.lean(0.015 + breath * 0.018), glance * 0.07, lx * shift * 0.03);
    pose.set('neck', this.lean(0.05), glance * 0.22, -lx * shift * 0.03 + glance * 0.04);
    pose.set('head', this.lean(0.03 + breath * 0.006), glance * 0.38, -lx * shift * 0.02 + glance * 0.05);
    const lift = breath * 0.03 + shrug * 0.14;
    pose.set('leftShoulder', 0, 0, -lx * (0.01 + lift));
    pose.set('rightShoulder', 0, 0, lx * (0.01 + lift * 0.9));
    // the loaded leg stays straight; the free leg relaxes: knee bent, a little forward and turned out
    this.setLeg(pose, 1, 0.02 + 0.07 * loadR, 0.03 + 0.2 * loadR, 0.0, 0, 0.0, 0.015 + 0.06 * loadR);
    this.setLeg(pose, -1, 0.02 + 0.07 * loadL, 0.03 + 0.2 * loadL, 0.0, 0, 0.0, 0.015 + 0.06 * loadL);
    // arms hang close to the body with the elbows a little forward; they sway very slightly with the weight shift
    this.curl.left = this.curl.right = 0.5;
    const sway = shift * 0.05;
    this.setArm(pose, 1, 0.1 + breath * 0.012 + sway, 1.34 - breath * 0.012, 0.42 + 0.04 * Math.sin(t * 0.7), 0.24, 0.2);
    this.setArm(pose, -1, 0.14 + breath * 0.012 - sway, 1.34 + breath * 0.012, 0.5 + 0.04 * Math.sin(t * 0.8 + 1), 0.24, 0.2);
  }

  buildGait(pose, speed, ctx) {
    pose.clear();
    const p = gaitParams(speed, this.params);
    const dims = this.dims;
    const gL = this.phase;
    const gR = this.phase + 0.5;
    legPose(gL, p, dims, this.legA);
    legPose(gR, p, dims, this.legB);
    const run = smoothstep(speed, 5.4, 7.2);                // 0 = walking, 1 = running
    const accelLean = clamp((ctx.accel ?? 0) * 0.012, -0.08, 0.14);
    const totalLean = p.lean + accelLean;
    const pelvisTilt = totalLean * 0.35;
    const spineLean = totalLean * 0.35;
    const chestLean = totalLean * 0.3;
    // turning: bank into the corner
    const bank = clamp(-(ctx.turnRate ?? 0) * Math.min(speed, 8) * 0.028, -0.28, 0.28);
    const cL = Math.cos(TAU * (gL - p.hipShift));       // +1 when the left leg is furthest forward
    const roll = p.pelvisRoll * Math.sin(TAU * gL);
    const twist = p.twist;
    pose.set('hips', this.lean(pelvisTilt), -this.leftX * twist * 0.55 * cL, -this.leftX * roll + this.leftX * bank * 0.35);
    pose.set('spine', this.lean(spineLean), this.leftX * twist * 0.6 * cL, this.leftX * roll * 0.7 + this.leftX * bank * 0.4);
    pose.set('chest', this.lean(chestLean), this.leftX * twist * 0.75 * cL, this.leftX * bank * 0.3);
    pose.set('neck', this.lean(-totalLean * 0.25), -this.leftX * twist * 0.4 * cL, -this.leftX * bank * 0.35);
    pose.set('head', this.lean(-totalLean * 0.3), -this.leftX * twist * 0.5 * cL, -this.leftX * bank * 0.3);
    const abd = 0.02 + 0.02 * run;
    this.setLeg(pose, 1, this.legA.hip, this.legA.knee, this.legA.foot, this.legA.toe, pelvisTilt, abd);
    this.setLeg(pose, -1, this.legB.hip, this.legB.knee, this.legB.foot, this.legB.toe, pelvisTilt, abd);

    this.curl.left = this.curl.right = 0.32 + 0.18 * run;      // relaxed hands trailing behind, not fists
    // Arms swing opposite to the legs. Upper arm leads, forearm lags behind by `elbowLag`, hand lags a bit more.
    for (const side of [1, -1]) {
      const g = side > 0 ? gL : gR;
      const phase = TAU * (g - p.hipShift);
      // walking: arms swing opposite to the legs. running: both arms are thrown back behind the body and only flutter a little
      const swing = (1 - run) * (0.05 - p.armAmp * Math.cos(phase)) + run * (-1.0 - 0.2 * Math.cos(phase));   // forward-positive
      const forearmPhase = TAU * (g - p.hipShift - p.elbowLag);
      const elbow = (1 - run) * (p.elbowBase - p.elbowSwing * Math.cos(forearmPhase)) + run * (0.38 - 0.16 * Math.cos(forearmPhase));
      const handPhase = TAU * (g - p.hipShift - p.elbowLag * 1.8);
      const wrist = 0.18 + 0.3 * run * Math.max(0, -Math.cos(handPhase)) * 0.6;
      const drop = 1.2 + 0.05 * run;
      const roll = 0.1 + 0.1 * run;
      this.setArm(pose, side, swing, drop, elbow, wrist, roll, 0.12 * run * Math.cos(forearmPhase));
      const lift = 0.025 * Math.cos(phase);                                // clavicle follows the arm swing
      pose.set(side > 0 ? 'leftShoulder' : 'rightShoulder', 0, side * this.leftX * 0.07 * Math.cos(phase) * run, -side * this.leftX * lift);
    }
  }

  buildAir(pose, ctx) {
    pose.clear();
    const vy = ctx.vy ?? 0;
    this.curl.left = this.curl.right = 0.5;
    const rise = smoothstep(vy, -2.5, 3.5);                // 0 = falling, 1 = rising
    const s = this.airSide;
    const lead = 0.25 + 0.75 * rise;
    // leading leg tucks forward, trailing leg extends back while rising; both reach down for the ground when falling
    this.setLeg(pose, s, lerp(0.38, 1.05, lead), lerp(0.28, 1.25, rise), lerp(-0.3, -0.1, rise), 0.1, 0.05, 0.05);
    this.setLeg(pose, -s, lerp(0.28, -0.3, rise), lerp(0.22, 0.95, rise), lerp(-0.45, -0.7, rise), 0.4, 0.05, 0.08);
    pose.set('hips', this.lean(0.05));
    pose.set('spine', this.lean(0.05), 0, 0);
    pose.set('chest', this.lean(0.03), 0, 0);
    pose.set('head', this.lean(-0.06), 0, 0);
    this.setArm(pose, 1, lerp(0.35, 1.0, rise), lerp(0.55, 0.85, rise), lerp(0.5, 0.75, rise), 0.2, 0.2);
    this.setArm(pose, -1, lerp(0.35, 0.8, rise), lerp(0.55, 0.85, rise), lerp(0.5, 0.75, rise), 0.2, 0.2);
  }

  buildDrive(pose, t, ctx) {
    pose.clear();
    const steer = ctx.steer ?? 0;
    this.curl.left = this.curl.right = 0.7;
    this.setLeg(pose, 1, 1.45, 1.45, 0.12, 0, 0, 0.04);
    this.setLeg(pose, -1, 1.42 + 0.03 * Math.sin(t * 1.7), 1.45, 0.0, 0, 0, 0.04);
    pose.set('hips', this.lean(-0.05), 0, 0);
    pose.set('spine', this.lean(-0.02), this.leftX * steer * 0.1, 0);
    pose.set('chest', 0, this.leftX * steer * 0.12, 0);
    pose.set('neck', 0, this.leftX * steer * 0.14, 0);
    pose.set('head', this.lean(0.02), this.leftX * steer * 0.2, 0);
    if (this.state === 'sit') {
      // sitting on a chair / sofa: back straight, hands resting on the thighs, now and then a glance around
      const t2 = this.clock;
      const look = Math.sin(t2 * 0.33) * Math.sin(t2 * 0.19);
      const breath = Math.sin(t2 * 1.5) * 0.02;
      this.curl.left = this.curl.right = 0.3;
      pose.set('hips', this.lean(-0.03), 0, 0);
      pose.set('spine', this.lean(0.03 + breath), look * 0.05, 0);
      pose.set('chest', this.lean(0.02 + breath), look * 0.08, 0);
      pose.set('neck', this.lean(0.03), look * 0.15, 0);
      pose.set('head', this.lean(0.0), look * 0.25, 0);
      this.setArm(pose, 1, 0.48, 1.2, 1.0, 0.12, 0.25);
      this.setArm(pose, -1, 0.48, 1.2, 1.0, 0.12, 0.25);
      return;
    }
    // both hands on the wheel; turning it moves one hand up and the other down
    this.setArm(pose, 1, 0.95 - 0.16 * steer * this.leftX, 1.02, 0.78 + 0.12 * steer * this.leftX, 0.1, 0.15);
    this.setArm(pose, -1, 0.95 + 0.16 * steer * this.leftX, 1.02, 0.78 - 0.12 * steer * this.leftX, 0.1, 0.15);
  }

  buildOverlay(pose, ctx) {
    pose.clear();
    const t = this.clock;
    const o = this.overlay;
    if (o === 'cast') {
      this.curl.right = 0.1; this.curl.left = 0.75;
      // evoker pose: right arm thrust at the target, left hand drawn back to the chest
      pose.set('spine', this.lean(0.06), this.leftX * 0.12, 0);
      pose.set('chest', this.lean(0.05), this.leftX * 0.2, 0);
      pose.set('head', this.lean(-0.04), this.leftX * -0.08, 0);
      this.setArm(pose, -1, 1.58, 1.2, 0.1, -0.1, 0.0);
      this.setArm(pose, 1, 0.3, 1.0, 1.75, 0.3, 0.3);
    } else if (o === 'evoker') {
      // Persona-3 summon: draw the Evoker, raise it to the temple, hold a breath, pull the trigger, recoil
      const t = this.overlayTime;
      const ease = (x) => x * x * (3 - 2 * x);
      const draw = ease(Math.min(1, t / 0.4));
      const fireAt = 0.66;
      if (t >= fireAt && !this.firedEvoker) {
        this.firedEvoker = true;
        this.evokerFlash = 1;
        this.hooks.onEvokerFire?.();
      }
      const since = Math.max(0, t - fireAt);
      const recoil = this.firedEvoker ? Math.exp(-since * 9) : 0;
      const tremble = t > 0.4 && !this.firedEvoker ? Math.sin(t * 38) * 0.012 : 0;
      this.curl.right = 0.95; this.curl.left = 0.4;
      const side = -1;                                   // the gun is in the character's right hand
      const sign = side * this.leftX;
      pose.set('spine', this.lean(0.02 + 0.03 * draw - 0.1 * recoil), -this.leftX * 0.1 * draw, 0);
      pose.set('chest', this.lean(0.02 - 0.06 * recoil), -this.leftX * 0.14 * draw, sign * 0.05 * recoil);
      pose.set('neck', this.lean(0.02), 0, sign * (0.1 * draw + 0.14 * recoil));
      pose.set('head', this.lean(0.03 - 0.05 * recoil), sign * 0.0, sign * (0.16 * draw + 0.22 * recoil));
      this.setArm(pose, 1, 0.06, 1.2, 0.3, 0.2, 0.1);                                 // left arm stays relaxed
      // right arm: upper arm out and forward, forearm folded up beside the head (the fold is about the model's Z axis)
      const E = this.evokerTune ?? EVOKER_POSE;
      const swing = 0.1 + (E.swing - 0.1) * draw + 0.08 * recoil;
      const drop = 1.2 + (E.drop - 1.2) * draw + 0.06 * recoil;
      this.setArm(pose, side, swing + tremble, drop, 0.2, -0.05, 0.0);
      this.forearmRoll.right = E.roll * draw;
      pose.set('rightForeArm', this.fw(0.2 + (E.flex - 0.2) * draw), 0, sign * (E.bendZ * draw - 0.12 * recoil));
      pose.set('rightHand', this.fw(E.handX * draw - 0.05), sign * E.handY * draw, sign * (E.handZ * draw + 0.1 * recoil));
    } else if (o === 'fire') {
      this.curl.left = this.curl.right = 0.95;
      const pitch = ctx.aimPitch ?? 0;
      const kick = this.recoil;
      pose.set('spine', this.lean(0.04 - 0.05 * kick), this.leftX * 0.14, 0);
      pose.set('chest', this.lean(0.03 - 0.04 * kick), this.leftX * 0.18, 0);
      pose.set('neck', this.lean(0.02), this.leftX * -0.1, 0);
      pose.set('head', this.lean(0.0 + pitch * 0.2), this.leftX * -0.1, 0);
      this.setArm(pose, -1, 1.5 + pitch + 0.16 * kick, 1.12, 0.1 + 0.3 * kick, -0.05 + 0.2 * kick, -0.1);
      this.setArm(pose, 1, 1.38 + pitch + 0.1 * kick, 1.02, 0.62 + 0.2 * kick, 0.1, 0.45);
    } else if (o === 'dash') {
      this.curl.left = this.curl.right = 0.95;
      pose.set('hips', this.lean(0.2), this.leftX * 0.2, 0);
      pose.set('spine', this.lean(0.2), -this.leftX * 0.3, 0);
      pose.set('chest', this.lean(0.2), -this.leftX * 0.1, 0);
      pose.set('neck', this.lean(-0.2), 0, 0);
      pose.set('head', this.lean(-0.2), 0, 0);
      this.setLeg(pose, -1, 0.98, 0.78, 0.1, 0, 0.2, 0.05);
      this.setLeg(pose, 1, -0.78, 0.38, -0.7, 0.6, 0.2, 0.06);
      this.setArm(pose, -1, -0.95, 0.95, 0.55, 0.2, 0.2);
      this.setArm(pose, 1, 0.85, 1.0, 1.1, 0.2, 0.3);
    } else if (o === 'hit') {
      pose.set('hips', this.lean(-0.08), 0, 0);
      pose.set('spine', this.lean(-0.18), 0, 0);
      pose.set('chest', this.lean(-0.14), 0, 0);
      pose.set('neck', this.lean(0.1), 0, 0);
      pose.set('head', this.lean(0.18), 0.12, 0);
      this.setLeg(pose, 1, 0.18, 0.35, 0, 0, -0.08, 0.1);
      this.setLeg(pose, -1, -0.1, 0.25, -0.05, 0, -0.08, 0.1);
      this.setArm(pose, 1, 0.5, 0.65, 0.7, 0.3, 0.2);
      this.setArm(pose, -1, 0.35, 0.7, 0.8, 0.3, 0.2);
    }
    void t;
  }

  update(dt, speed = 0, ctx = {}) {
    this.clock += dt;
    this.mixer?.update(dt);
    this.landTimer = Math.max(0, this.landTimer - dt);
    this.recoil = Math.max(0, this.recoil - dt * 7);
    if (this.fallbackParts) {
      this.updateFallback(speed);
      return;
    }
    const state = this.state;
    const air = state === 'jump' || state === 'fall';
    const drive = state === 'drive' || state === 'sit';
    const grounded = !air && !drive;
    const blend = (current, target, rate) => current + (target - current) * (1 - Math.exp(-rate * dt));
    this.wAir = blend(this.wAir, air ? 1 : 0, air ? 24 : 16);
    this.wDrive = blend(this.wDrive, drive ? 1 : 0, 12);
    const moving = grounded ? smoothstep(speed, 0.25, 1.4) : 0;
    this.wGait = blend(this.wGait, moving, 14);

    // gait phase: advance so the planted foot does not slide at this ground speed
    const params = gaitParams(Math.max(speed, 0.3), this.params);
    if (this.wGait > 0.02) {
      const rate = phaseRate(params, this.dims, Math.max(speed, 0.3));
      const previousHalf = Math.floor(this.phase * 2);
      this.phase += dt * rate;
      const half = Math.floor(this.phase * 2);
      if (half !== previousHalf && grounded && speed > 0.8) this.hooks.onStep?.(speed > 5.2, half % 2 === 0 ? -1 : 1);
    }
    this.phase -= Math.floor(this.phase);

    // blend base poses by weight
    const { idle, gait, air: airPose, drive: drivePose, overlay, final } = this.poses;
    this.buildIdle(idle, this.clock);
    if (this.wGait > 0.01) this.buildGait(gait, speed, ctx);
    if (this.wAir > 0.01) this.buildAir(airPose, ctx);
    if (this.wDrive > 0.01) this.buildDrive(drivePose, this.clock, ctx);
    const wGait = this.wGait;
    const wAir = this.wAir;
    const wDrive = this.wDrive;
    const wIdle = Math.max(0, 1 - wGait) * (1 - wAir) * (1 - wDrive);
    const wGaitEff = wGait * (1 - wAir) * (1 - wDrive);
    const out = final.a;
    for (let i = 0; i < out.length; i++) {
      out[i] = idle.a[i] * wIdle + (wGaitEff > 0 ? gait.a[i] * wGaitEff : 0) + (wAir > 0.001 ? airPose.a[i] * wAir : 0) + (wDrive > 0.001 ? drivePose.a[i] * wDrive : 0);
    }
    // normalise (weights may not sum to exactly 1 while blending)
    const sum = wIdle + wGaitEff + wAir + wDrive;
    if (sum > 0.0001 && Math.abs(sum - 1) > 0.001) for (let i = 0; i < out.length; i++) out[i] /= sum;

    // overlay layer
    const wantOverlay = this.overlay ? 1 : 0;
    this.overlayWeight = blend(this.overlayWeight, wantOverlay, wantOverlay ? 22 : 11);
    if (this.overlay) this.overlayTime += dt;
    if (this.evoker) {
      this.evokerFlash = Math.max(0, this.evokerFlash - dt * 5);
      this.evoker.holder.visible = this.overlay === 'evoker' && this.overlayWeight > 0.04;
      this.evoker.glowMaterial.opacity = this.evokerFlash;
      this.evoker.muzzle.scale.setScalar(1 + this.evokerFlash * 2.4);
    }
    if (this.overlayWeight > 0.01 && this.overlay) {
      this.buildOverlay(overlay, ctx);
      const mask = this.overlayMask;
      for (let k = 0; k < KEYS.length; k++) {
        const w = this.overlayWeight * mask[k];
        if (w <= 0) continue;
        for (let c = 0; c < 3; c++) out[k * 3 + c] += (overlay.a[k * 3 + c] - out[k * 3 + c]) * w;
      }
    }

    // landing absorption
    if (this.landTimer > 0) {
      const k = Math.sin((this.landTimer / 0.24) * Math.PI) * this.landPower;
      const bendLeg = (key, hipExtra, kneeExtra) => {
        out[IDX[key] * 3] += this.fw(hipExtra * k);
      };
      bendLeg('leftLeg', 0.5); bendLeg('rightLeg', 0.5);
      out[IDX.leftLowerLeg * 3] += this.lean(0.9 * k); out[IDX.rightLowerLeg * 3] += this.lean(0.9 * k);
      out[IDX.spine * 3] += this.lean(0.16 * k); out[IDX.chest * 3] += this.lean(0.1 * k);
      out[IDX.leftArm * 3] += this.fw(0.25 * k); out[IDX.rightArm * 3] += this.fw(0.25 * k);
      void bendLeg;
    }

    this.applyPose(final);
    this.updatePelvis(final, params, speed);
  }

  // Each bone keeps its rest orientation relative to its (already posed) parent and is then rotated by its model-space
  // delta D:   world = D * parentWorld * restLocal.   So the elbow bends about the model's X axis *after* the upper arm has
  // been lowered, instead of being applied in the T-pose frame (where an X rotation is just a roll about the forearm).
  applyPose(pose) {
    const a = pose.a;
    const parentQ = this.tmpQ;
    for (let k = 0; k < KEYS.length; k++) {
      const bone = this.bones[KEYS[k]];
      if (!bone) continue;
      const rest = this.rest.get(bone);
      this.euler.set(a[k * 3], a[k * 3 + 1], a[k * 3 + 2], 'XYZ');
      this.delta.setFromEuler(this.euler);
      const parentWorld = (bone.parent && this.worldQ.get(bone.parent)) || rest.parent;
      parentQ.copy(parentWorld).invert();
      const animated = this.activeAction ? bone.quaternion.clone() : null;
      bone.quaternion.copy(parentQ).multiply(this.delta).multiply(parentWorld).multiply(this.restFrame(rest, KEYS[k]));
      let world = this.worldQ.get(bone);
      if (!world) { world = new THREE.Quaternion(); this.worldQ.set(bone, world); }
      world.copy(this.delta).multiply(parentWorld).multiply(this.restFrame(rest, KEYS[k]));
      if (animated && this.clipWeight > 0) bone.quaternion.slerp(animated, this.clipWeight);
    }
    this.applyFingers();
  }

  // rest.local with an extra rotation applied in the bone's T-pose frame (about the T-pose limb axis).
  restFrame(rest, key) {
    let roll = 0;
    if (key === 'leftForeArm') roll = this.forearmRoll.left * this.leftX;
    else if (key === 'rightForeArm') roll = -this.forearmRoll.right * this.leftX;
    if (!roll) return rest.local;
    this.twistEuler.set(roll, 0, 0, 'XYZ');
    this.twistQ.setFromEuler(this.twistEuler);
    // Lr = parentRest^-1 * R * parentRest, then rest.local
    const q = this.restTmp || (this.restTmp = new THREE.Quaternion());
    q.copy(rest.parentInverse).multiply(this.twistQ).multiply(rest.parent).multiply(rest.local);
    return q;
  }

  // Loosely curled fingers: rotate each phalanx about the T-pose Z axis (towards the palm).
  applyFingers() {
    const q = this.fingerQ || (this.fingerQ = new THREE.Quaternion());
    for (const finger of this.fingers) {
      const rest = this.rest.get(finger.bone);
      if (!rest) continue;
      const curl = finger.side > 0 ? this.curl.left : this.curl.right;
      const shape = finger.kind === 'thumb' ? [0.1, 0.2, 0.15] : finger.kind === 'pinky' ? [1.05, 1.0, 0.8] : [0.95, 1.05, 0.8];
      const angle = curl * shape[finger.joint - 1];
      // palms face down in the T-pose: curling = rotating the finger towards -Y = about Z, sign depends on the side
      this.twistEuler.set(finger.kind === 'thumb' ? 0 : 0, 0, -finger.side * this.leftX * angle, 'XYZ');
      this.twistQ.setFromEuler(this.twistEuler);
      q.copy(rest.parentInverse).multiply(this.twistQ).multiply(rest.parent).multiply(rest.local);
      finger.bone.quaternion.copy(q);
    }
  }

  // Vertical placement of the whole body from the legs' forward kinematics: planted feet touch the ground.
  updatePelvis(pose, params, speed) {
    const a = pose.a;
    const fwd = this.fwd;
    const dims = this.dims;
    const angleOf = (side) => {
      const s = side > 0 ? 'left' : 'right';
      const hips = a[IDX.hips * 3];
      const thigh = a[IDX[`${s}Leg`] * 3];
      const knee = a[IDX[`${s}LowerLeg`] * 3];
      const foot = a[IDX[`${s}Foot`] * 3];
      // total rotation about X of each segment, converted back to forward swing angles (swing = -fwd * rotation)
      const thighAbs = -fwd * (hips + thigh);
      const shankAbs = -fwd * (hips + thigh + knee);
      const footAbs = -fwd * (hips + thigh + knee + foot);
      return { hip: thighAbs, knee: thighAbs - shankAbs, foot: footAbs };
    };
    const left = angleOf(1);
    const right = angleOf(-1);
    legFK(left, dims, this.fk);
    const hL = this.fk.hipHeight;
    legFK(right, dims, this.fk);
    const hR = this.fk.hipHeight;
    let height = Math.max(hL, hR);                                   // generic: the lower foot touches, the other floats
    if (this.wGait > 0.02) {
      const mid = pelvisMid(params, dims, Math.max(speed, 0.3));
      const gaitHeight = pelvisHeight(this.phase, params, dims, mid);
      height += (gaitHeight - height) * this.wGait;                  // smoothed bob while running
    }
    const plant = height - this.standHeight;
    const airOrSeat = Math.max(this.wAir, this.wDrive);
    const target = plant * (1 - airOrSeat) - this.seatDrop() * this.wDrive;
    this.pelvisY = target;
    this.model.position.y = this.modelBaseY + target;
  }

  seatDrop() { return this.state === 'sit' ? (this.seatDropValue ?? 0.38) : 0.36; }

  updateFallback(speed) {
    const t = this.clock;
    const running = this.state === 'run';
    const moving = this.state === 'walk' || running;
    const frequency = running ? 9.5 : 6.2;
    const amplitude = moving ? (running ? 0.62 : 0.38) * clamp(speed / (running ? 7.4 : 4.5), 0.35, 1.2) : 0;
    const stride = Math.sin(t * frequency) * amplitude;
    const knee = Math.max(0, Math.sin(t * frequency + Math.PI)) * (running ? 0.62 : 0.32);
    const idleBreath = this.state === 'idle' ? Math.sin(t * 1.3) * 0.025 : 0;
    const bob = moving ? Math.abs(Math.sin(t * frequency * 2)) * (running ? 0.045 : 0.025) : Math.sin(t * 1.3) * 0.006;
    const f = this.fallbackParts;
    f.leftArm.rotation.x = moving ? -stride * 0.45 : (this.state === 'drive' ? -0.45 : this.state === 'cast' ? -0.9 : -0.04 + idleBreath);
    f.rightArm.rotation.x = moving ? stride * 0.45 : (this.state === 'drive' ? -0.45 : this.state === 'cast' ? -0.6 : 0.04 - idleBreath);
    f.leftLeg.rotation.x = stride;
    f.rightLeg.rotation.x = -stride;
    f.leftLowerLeg.rotation.x = knee;
    f.rightLowerLeg.rotation.x = Math.max(0, Math.sin(t * frequency)) * (running ? 0.62 : 0.32);
    f.torso.position.y = 0.95 + bob;
    f.root.rotation.x = running ? 0.19 : this.state === 'cast' ? -0.08 : 0;
  }
}

function lerp(a, b, t) { return a + (b - a) * t; }

function makeFallback() {
  const root = new THREE.Group();
  const parts = {};
  const navy = new THREE.MeshStandardMaterial({ color: 0x152847, roughness: 0.58 });
  const pants = new THREE.MeshStandardMaterial({ color: 0x101b2c, roughness: 0.75 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe7bd9e, roughness: 0.8 });
  const hair = new THREE.MeshStandardMaterial({ color: 0x17253b, roughness: 0.72 });
  const headphone = new THREE.MeshStandardMaterial({ color: 0x1bc5ed, metalness: 0.4, roughness: 0.35, emissive: 0x073746 });
  const add = (parent, geometry, material, x, y, z) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const body = new THREE.Group();
  body.position.y = 0.95;
  root.add(body);
  parts.torso = body;
  add(body, new THREE.BoxGeometry(0.43, 0.55, 0.24), navy, 0, 0, 0);
  add(body, new THREE.BoxGeometry(0.16, 0.08, 0.26), new THREE.MeshStandardMaterial({ color: 0xc7d7e4 }), 0, 0.13, 0.015);
  add(body, new THREE.BoxGeometry(0.1, 0.26, 0.27), new THREE.MeshStandardMaterial({ color: 0x242f42 }), 0, -0.13, 0.02);
  add(body, new THREE.SphereGeometry(0.155, 16, 12), skin, 0, 0.47, 0.015);
  add(body, new THREE.SphereGeometry(0.168, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.64), hair, 0, 0.54, 0);
  for (let i = 0; i < 5; i++) {
    const bang = add(body, new THREE.ConeGeometry(0.065, 0.22, 5), hair, -0.12 + i * 0.06, 0.39, 0.12);
    bang.rotation.x = Math.PI;
    bang.rotation.z = (i - 2) * 0.12;
  }
  const legs = [];
  const lowerLegs = [];
  for (const x of [-0.12, 0.12]) {
    const leg = new THREE.Group();
    leg.position.set(x, -0.28, 0);
    body.add(leg);
    add(leg, new THREE.BoxGeometry(0.14, 0.25, 0.16), pants, 0, -0.12, 0);
    const shin = new THREE.Group();
    shin.position.set(0, -0.24, 0);
    leg.add(shin);
    add(shin, new THREE.BoxGeometry(0.13, 0.24, 0.15), pants, 0, -0.12, 0);
    add(shin, new THREE.BoxGeometry(0.16, 0.1, 0.27), new THREE.MeshStandardMaterial({ color: 0x192331 }), 0, -0.25, 0.035);
    legs.push(leg);
    lowerLegs.push(shin);
  }
  const arms = [];
  for (const x of [-0.28, 0.28]) {
    const arm = new THREE.Group();
    arm.position.set(x, 0.22, 0);
    body.add(arm);
    add(arm, new THREE.BoxGeometry(0.13, 0.43, 0.15), navy, 0, -0.19, 0);
    add(arm, new THREE.SphereGeometry(0.07, 10, 8), skin, 0, -0.43, 0);
    arms.push(arm);
  }
  const band = add(body, new THREE.TorusGeometry(0.18, 0.025, 8, 24), headphone, 0, 0.51, 0.015);
  band.rotation.x = Math.PI / 2;
  parts.leftArm = arms[0];
  parts.rightArm = arms[1];
  parts.leftLeg = legs[0];
  parts.rightLeg = legs[1];
  parts.leftLowerLeg = lowerLegs[0];
  parts.rightLowerLeg = lowerLegs[1];
  parts.root = root;
  return { root, parts };
}

export class Player {
  constructor(scene, camera, world) {
    this.scene = scene;
    this.camera = camera;
    this.world = world;
    // scratch objects: the update loop allocates nothing
    this.up = new THREE.Vector3(0, 1, 0);
    this.tmpForward = new THREE.Vector3();
    this.tmpRight = new THREE.Vector3();
    this.tmpDesired = new THREE.Vector3();
    this.tmpTarget = new THREE.Vector3();
    this.tmpDirection = new THREE.Vector3();
    this.animContext = { grounded: true, vy: 0, turnRate: 0, accel: 0, steer: 0, aimPitch: 0 };
    this.lastSpeed = 0;
    this.groundY = 0;
    this.seat = null;          // set while sitting on furniture
    this.frozen = false;       // set while a scripted action (sleeping, treatment) runs
    this.group = new THREE.Group();
    this.spawnPosition = new THREE.Vector3(0, 0, 10);
    this.group.position.copy(this.spawnPosition);
    this.group.rotation.y = 0;
    scene.add(this.group);
    this.position = this.group.position;
    this.yaw = Math.PI;
    this.cameraYaw = 0;
    this.cameraPitch = 0.16;
    this.velocity = new THREE.Vector3();
    this.knockbackVelocity = new THREE.Vector3();
    this.verticalVelocity = 0;
    this.grounded = true;
    this.isDriving = false;
    this.avatar = null;
    this.animator = null;
    const fallback = makeFallback();
    this.avatar = fallback.root;
    this.group.add(this.avatar);
    this.avatarBaseScale = this.avatar.scale.clone();
    this.avatarBasePosition = this.avatar.position.clone();
    this.avatarSeated = false;
    this.animator = new AnimationController(this.avatar, [], fallback.parts, this.animHooks());
    this.dashTimer = 0;
    this.dashVector = new THREE.Vector3();
    this.targetCamera = new THREE.Vector3();
    this.cameraLook = new THREE.Vector3();
    this.cameraShake = 0;
    this.cameraPullTimer = 0;
    this.cameraPull = 0;
    this.poseTimer = 0;
    this.poseState = 'idle';
    this.invulnerableTimer = 0;
    this.health = 100;
    this.hp = this.health;
    this.maxHp = this.health;
    this.stamina = 100;
    this.exhausted = false;
    this.maxStamina = 100;
    this.speedMultiplier = 1;
    this.staminaRegenMultiplier = 1;
    this.healthRegenRate = 0;
    this.isDead = false;
    this.damageInterceptor = null;
    this.cameraDistanceBonus = 0;
  }

  async loadModel(path) {
    const loader = new FBXLoader();
    loader.setResourcePath('./assets/models/');
    const model = await new Promise((resolve, reject) => {
      loader.load(path, resolve, undefined, reject);
    });
    const boneNames = [];
    model.traverse((object) => {
      if (object.isBone) boneNames.push(object.name);
    });
    console.info('[Makoto FBX bones]', boneNames);
    const textureLoader = new THREE.TextureLoader();
    const textureFiles = [
      { filename: 'p3hero.png', url: './assets/models/p3hero.png' },
      { filename: 'p3hero.png', url: './Makoto%20Yuki/textures/p3hero.png' }
    ];
    const textureCache = new Map();
    const loadTexture = async (url) => {
      if (!textureCache.has(url)) {
        textureCache.set(url, textureLoader.loadAsync(url).then((texture) => {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.flipY = true; // FBX UVs are V-up: flipY=false rendered the atlas upside down
          texture.anisotropy = 8;
          return texture;
        }));
      }
      return textureCache.get(url);
    };
    const bounds = new THREE.Box3().setFromObject(model);
    const height = bounds.max.y - bounds.min.y;
    if (!Number.isFinite(height) || height <= 0) throw new Error('The FBX has no measurable height.');
    const scale = 1.75 / height;
    model.scale.setScalar(scale);
    model.position.y = -bounds.min.y * scale;
    const meshes = [];
    model.traverse((object) => {
      if (object.isMesh) meshes.push(object);
    });
    for (const object of meshes) {
      object.castShadow = true;
      object.receiveShadow = true;
      object.frustumCulled = false;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (!material) continue;
        if (!material.map) {
          const targetName = `${object.name} ${material.name}`.toLowerCase();
          const names = targetName.split(/[^a-z0-9]+/).filter((part) => part.length > 2);
          const candidates = textureFiles.filter((file) => {
            const filename = file.filename.toLowerCase().replace(/\.[^.]+$/, '');
            return names.some((name) => filename.includes(name) || name.includes(filename));
          });
          for (const candidate of candidates) {
            try {
              material.map = await loadTexture(candidate.url);
              console.info(`[Makoto texture] mesh="${object.name}" material="${material.name}" map="${candidate.filename}"`);
              break;
            } catch (error) {
              if (candidate === candidates[candidates.length - 1]) throw error;
            }
          }
          if (!material.map) {
            console.warn(`[Makoto texture] No filename match for mesh="${object.name}" material="${material.name}".`);
            continue;
          }
        } else {
          const textureName = material.map.image?.currentSrc || material.map.image?.src || material.map.source?.data?.name || 'FBX embedded texture';
          console.info(`[Makoto texture] mesh="${object.name}" material="${material.name}" map="${textureName}"`);
        }
        material.map.colorSpace = THREE.SRGBColorSpace;
        material.map.flipY = true;
        // Phong defaults give plastic highlights on cel-shaded art; keep it matte and anime-looking
        if (material.specular) material.specular.setScalar(0.04);
        material.shininess = 12;
        // the street is dark; a faint self-lit copy of the texture keeps Makoto readable at night
        material.emissive = new THREE.Color(0xffffff);
        material.emissiveMap = material.map;
        material.emissiveIntensity = 0.22;
        material.color.set(0xffffff);
        material.needsUpdate = true;
      }
    }
    this.group.remove(this.avatar);
    this.disposeAvatar(this.avatar);
    this.avatar = model;
    this.group.add(model);
    this.avatarBaseScale = model.scale.clone();
    this.avatarBasePosition = model.position.clone();
    this.avatarSeated = false;
    this.animator = new AnimationController(model, model.animations, null, this.animHooks());
    this.group.rotation.y = 0;
    return model;
  }

  disposeAvatar(avatar) {
    avatar.traverse((object) => {
      object.geometry?.dispose();
      if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
      else object.material?.dispose();
    });
  }

  setAvatarSeated(seated) {
    if (!this.avatar) return;
    if (this.animator?.fallbackParts) {
      // procedural placeholder body keeps the old squash
      if (seated && !this.avatarSeated) this.avatar.scale.set(this.avatarBaseScale.x, this.avatarBaseScale.y * 0.78, this.avatarBaseScale.z);
      else if (!seated && this.avatarSeated) this.avatar.scale.copy(this.avatarBaseScale);
    }
    this.avatarSeated = seated;
    this.avatar.visible = true;
  }

  animHooks() {
    return {
      onStep: (running, side) => { if (this.grounded && !this.isDriving) sfx.footstep(running, side); },
      onEvokerFire: () => this.onEvokerFire?.()
    };
  }

  rotateCamera(dx, dy) {
    this.cameraYaw -= dx * 0.0025;
    this.cameraPitch = clamp(this.cameraPitch + dy * 0.0018, -0.45, 0.65);
  }

  jump() {
    if (this.grounded && !this.isDriving && !this.isDead) {
      this.verticalVelocity = 6.1;
      this.grounded = false;
      sfx.jump();
    }
  }

  dash(direction, strength) {
    if (this.isDriving || this.isDead) return;
    this.dashVector.copy(direction).setY(0).normalize().multiplyScalar(strength);
    this.dashTimer = 0.34;
    this.invulnerableTimer = 0.48;
  }

  get isSeated() { return Boolean(this.seat); }

  sit(seat) {
    if (this.isDriving || this.isDead || this.frozen) return false;
    this.seat = { position: seat.position.clone(), yaw: seat.yaw, drop: seat.drop ?? 0.38 };
    this.velocity.set(0, 0, 0);
    this.verticalVelocity = 0;
    this.grounded = true;
    this.yaw = seat.yaw;
    return true;
  }

  // Stand up in front of the seat; the normal collision pass pushes the player out of any table or counter.
  stand() {
    if (!this.seat) return;
    this.position.x += Math.sin(this.seat.yaw) * 0.85;
    this.position.z += Math.cos(this.seat.yaw) * 0.85;
    this.seat = null;
    this.animator.seatDropValue = undefined;
  }

  playPose(state, duration) {
    this.poseState = state;
    this.poseTimer = duration;
    if (state === 'fire') this.animator?.kick(1);
  }

  update(dt, input, vehicles) {
    this.invulnerableTimer = Math.max(0, this.invulnerableTimer - dt);
    if (this.isDead) {
      this.velocity.set(0, 0, 0);
      this.updateCamera(dt, false);
      return;
    }
    if (this.isDriving) {
      if (vehicles.entering && vehicles.activeVehicle) {
        this.position.lerp(vehicles.entryTarget, 1 - Math.exp(-10 * dt));
        this.avatar.visible = true;
        this.animator.overlayLocked = true;
        this.animator.setOverlay(null);
        this.animator.setState('walk');
        this.animator.update(dt, 3.4, this.animContext);
        this.updateCamera(dt, false);
        return;
      } else if (vehicles.activeVehicle) {
        this.position.copy(vehicles.activeVehicle.group.position);
        this.position.y = 0.12;
        this.group.rotation.y = vehicles.activeVehicle.group.rotation.y;
        this.setAvatarSeated(true);
        this.animator.overlayLocked = true;
        this.animator.setOverlay(null);
        this.animator.setState('drive');
        this.animContext.steer = vehicles.activeVehicle.steer ?? 0;
        this.updateCamera(dt, true);
      }
      this.animator.update(dt, 0, this.animContext);
      return;
    }
    this.setAvatarSeated(false);
    this.avatar.visible = true;
    if (this.seat || this.frozen) {
      // held in place: sitting on furniture, or a scripted action is running
      this.velocity.set(0, 0, 0);
      this.knockbackVelocity.set(0, 0, 0);
      this.dashTimer = 0;
      this.poseTimer = 0;
      if (this.seat) {
        this.position.x = this.seat.position.x;
        this.position.z = this.seat.position.z;
        this.position.y = this.groundY;
        this.group.rotation.y = this.seat.yaw;
        this.animator.seatDropValue = this.seat.drop;
      }
      this.animator.overlayLocked = true;
      this.animator.setOverlay(null);
      this.animator.setState(this.seat ? 'sit' : 'idle');
      this.animContext.steer = 0;
      this.animator.update(dt, 0, this.animContext);
      this.updateCamera(dt, false);
      return;
    }
    let forwardInput = (input.w || input.arrowup ? 1 : 0) - (input.s || input.arrowdown ? 1 : 0);
    let sideInput = (input.d || input.arrowright ? 1 : 0) - (input.a || input.arrowleft ? 1 : 0);
    if (input.analogActive) {            // touch joystick: proportional movement
      forwardInput = -input.analogY;
      sideInput = input.analogX;
    }
    const cameraForward = this.camera.getWorldDirection(this.tmpForward).setY(0).normalize();
    const cameraRight = this.tmpRight.copy(cameraForward).cross(this.up).normalize();
    const desired = this.tmpDesired.copy(cameraForward).multiplyScalar(forwardInput).addScaledVector(cameraRight, sideInput);
    if (desired.lengthSq() > 1) desired.normalize();
    // Sprint drains stamina slowly. Once it is empty the player has to catch their breath (until stamina recovers to
    // 30%) instead of flickering between run and walk every frame, which is what happened while Shift stayed held.
    if (this.stamina <= 0) this.exhausted = true;
    else if (this.stamina >= this.maxStamina * 0.3) this.exhausted = false;
    const sprinting = Boolean(input.shift) && !this.exhausted && this.stamina > 0 && desired.lengthSq() > 0.02;
    if (sprinting) this.stamina = Math.max(0, this.stamina - dt * 6);
    else this.stamina = Math.min(this.maxStamina, this.stamina + dt * 16 * this.staminaRegenMultiplier);
    const speed = (sprinting ? 7.4 : 2.9) * this.speedMultiplier;
    this.velocity.x = THREE.MathUtils.damp(this.velocity.x, desired.x * speed, 11, dt);
    this.velocity.z = THREE.MathUtils.damp(this.velocity.z, desired.z * speed, 11, dt);
    this.knockbackVelocity.multiplyScalar(Math.exp(-3.2 * dt));
    if (this.dashTimer > 0) {
      this.dashTimer = Math.max(0, this.dashTimer - dt);
      this.velocity.x = this.dashVector.x;
      this.velocity.z = this.dashVector.z;
    }
    this.position.x += (this.velocity.x + this.knockbackVelocity.x) * dt;
    this.world?.resolveCircle(this.position, 0.3, this.velocity);
    this.position.z += (this.velocity.z + this.knockbackVelocity.z) * dt;
    this.world?.resolveCircle(this.position, 0.3, this.velocity);
    const worldLimit = Math.max(180, (this.world?.bounds ?? 185) - 5);
    this.position.x = clamp(this.position.x, -worldLimit, worldLimit);
    this.position.z = clamp(this.position.z, -worldLimit, worldLimit);
    // pavement is a few centimetres higher than the road: follow it smoothly
    const surface = this.world?.surfaceHeight ? this.world.surfaceHeight(this.position.x, this.position.z) - 0.055 : 0;
    if (this.grounded) this.groundY += (surface - this.groundY) * (1 - Math.exp(-18 * dt));
    else this.groundY = surface;
    if (!this.grounded) {
      this.verticalVelocity -= 18 * dt;
      this.position.y += this.verticalVelocity * dt;
      if (this.position.y <= this.groundY) {
        const impact = Math.min(1, Math.abs(this.verticalVelocity) / 9);
        this.position.y = this.groundY;
        this.verticalVelocity = 0;
        this.grounded = true;
        this.animator.landImpact(impact);
        sfx.land(impact);
      }
    } else {
      this.position.y = this.groundY;
    }
    const previousYaw = this.group.rotation.y;
    const aiming = this.poseTimer > 0 && this.poseState === 'fire';
    if (aiming || desired.lengthSq() > 0.02) {
      // while firing the body faces where the camera aims, otherwise where it moves
      this.yaw = aiming ? Math.atan2(cameraForward.x, cameraForward.z) : Math.atan2(desired.x, desired.z);
      const targetYaw = this.yaw + MODEL_YAW_OFFSET;
      const difference = Math.atan2(Math.sin(targetYaw - this.group.rotation.y), Math.cos(targetYaw - this.group.rotation.y));
      this.group.rotation.y += difference * (1 - Math.exp(-(aiming ? 22 : 12) * dt));
    }
    this.poseTimer = Math.max(0, this.poseTimer - dt);
    const planarSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    let motionState = !this.grounded ? (this.verticalVelocity > 0 ? 'jump' : 'fall') : (forwardInput || sideInput ? (sprinting ? 'run' : 'walk') : 'idle');
    let overlay = null;
    if (this.poseTimer > 0) overlay = this.poseState;
    else if (this.dashTimer > 0) overlay = 'dash';
    const context = this.animContext;
    const yawDelta = Math.atan2(Math.sin(this.group.rotation.y - previousYaw), Math.cos(this.group.rotation.y - previousYaw));
    context.turnRate += ((dt > 0 ? yawDelta / dt : 0) - context.turnRate) * (1 - Math.exp(-14 * dt));
    context.accel += ((dt > 0 ? (planarSpeed - this.lastSpeed) / dt : 0) - context.accel) * (1 - Math.exp(-10 * dt));
    this.lastSpeed = planarSpeed;
    context.grounded = this.grounded;
    context.vy = this.verticalVelocity;
    context.aimPitch = -this.cameraPitch * 0.8;
    context.steer = 0;
    this.animator.overlayLocked = true;
    this.animator.setState(motionState);
    this.animator.setOverlay(overlay === 'dash' || overlay === 'hit' || overlay === 'cast' || overlay === 'fire' || overlay === 'evoker' ? overlay : null);
    // while dashing the body speed is the dash speed; the dash pose already covers it
    this.animator.update(dt, overlay === 'dash' ? Math.min(planarSpeed, 7.4) : planarSpeed, context);
    this.updateCamera(dt, false);
  }

  damage(amount, knockback = new THREE.Vector3()) {
    if (this.invulnerableTimer > 0 || this.isDriving || this.isDead) return false;
    if (this.seat) this.stand();
    amount = Math.max(0, this.damageInterceptor?.(amount) ?? amount);
    if (amount === 0) return true;
    this.health = Math.max(0, this.health - amount);
    this.hp = this.health;
    this.isDead = this.hp <= 0;
    if (this.isDead) this.onDeath?.();
    this.knockbackVelocity.x += knockback.x;
    this.knockbackVelocity.z += knockback.z;
    this.verticalVelocity = Math.max(this.verticalVelocity, knockback.y);
    if (knockback.y > 0.1) this.grounded = false;
    this.cameraShake = Math.max(this.cameraShake, 0.35);
    this.invulnerableTimer = 0.65;
    this.playPose('hit', 0.32);
    sfx.hurt();
    return true;
  }

  reset() {
    this.group.position.copy(this.spawnPosition);
    this.group.rotation.set(0, 0, 0);
    this.position = this.group.position;
    this.yaw = Math.PI;
    this.cameraYaw = 0;
    this.cameraPitch = 0.16;
    this.velocity.set(0, 0, 0);
    this.knockbackVelocity.set(0, 0, 0);
    this.verticalVelocity = 0;
    this.grounded = true;
    this.isDriving = false;
    this.seat = null;
    this.frozen = false;
    this.health = this.maxHp;
    this.hp = this.maxHp;
    this.stamina = this.maxStamina;
    this.exhausted = false;
    this.speedMultiplier = 1;
    this.staminaRegenMultiplier = 1;
    this.healthRegenRate = 0;
    this.isDead = false;
    this.dashTimer = 0;
    this.dashVector.set(0, 0, 0);
    this.invulnerableTimer = 0;
    this.cameraShake = 0;
    this.cameraPullTimer = 0;
    this.cameraPull = 0;
    this.cameraDistanceBonus = 0;
    this.poseTimer = 0;
    this.poseState = 'idle';
    this.avatarSeated = false;
    this.avatar.visible = true;
    this.avatar.scale.copy(this.avatarBaseScale);
    this.avatar.position.copy(this.avatarBasePosition);
    this.groundY = 0;
    this.lastSpeed = 0;
    this.animContext.turnRate = 0;
    this.animContext.accel = 0;
    this.animator.overlayLocked = true;
    this.animator.reset();
    this.updateCamera(1, false);
  }

  updateCamera(dt, driving) {
    const target = this.tmpTarget.set(this.position.x, this.position.y + (driving ? 1.15 : 1.35), this.position.z);
    const yaw = this.cameraYaw + (driving ? this.group.rotation.y + Math.PI : 0);
    const baseDistance = driving ? 7.4 : 5.2 + this.cameraDistanceBonus;
    this.cameraPullTimer = Math.max(0, this.cameraPullTimer - dt);
    this.cameraPull = this.cameraPullTimer > 0
      ? Math.min(1, this.cameraPull + dt * 1.4)
      : Math.max(0, this.cameraPull - dt * 1.2);
    const distance = baseDistance + this.cameraPull * 3.4;
    const pitch = this.cameraPitch + (driving ? 0.05 : 0);
    this.targetCamera.set(
      target.x + Math.sin(yaw) * Math.cos(pitch) * distance,
      target.y + Math.sin(pitch) * distance + 0.5,
      target.z + Math.cos(yaw) * Math.cos(pitch) * distance
    );
    // pull the camera in front of any building between the player and the camera
    if (this.world?.segmentBuildingHit) {
      const t = this.world.segmentBuildingHit(target.x, target.y, target.z, this.targetCamera.x, this.targetCamera.y, this.targetCamera.z);
      if (t < 1) {
        const direction = this.tmpDirection.copy(this.targetCamera).sub(target);
        const length = direction.length();
        direction.divideScalar(length || 1);
        this.targetCamera.copy(target).addScaledVector(direction, Math.max(0.6, t * length - 0.35));
      }
    }
    this.camera.position.lerp(this.targetCamera, 1 - Math.exp(-7 * dt));
    this.camera.position.y = Math.max(0.65, this.camera.position.y);
    this.cameraLook.lerp(target, 1 - Math.exp(-9 * dt));
    this.cameraShake = Math.max(0, this.cameraShake - dt);
    if (this.cameraShake > 0) {
      const amplitude = this.cameraShake * 0.18;
      this.camera.position.x += (Math.random() - 0.5) * amplitude;
      this.camera.position.y += (Math.random() - 0.5) * amplitude;
    }
    this.camera.lookAt(this.cameraLook);
  }
}
