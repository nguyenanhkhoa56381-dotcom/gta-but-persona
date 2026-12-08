import * as THREE from 'three';
import { sfx } from './audio.js?v=2';

const cyan = new THREE.MeshBasicMaterial({ color: 0x4feaff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });

export class SkillSystem {
  constructor(scene, player, vehicles, npcs, hooks) {
    this.scene = scene;
    this.player = player;
    this.vehicles = vehicles;
    this.npcs = npcs;
    this.hooks = hooks;
    this.energy = 100;
    this.cooldowns = [0, 0];
    this.effects = [];
    this.persona = null;
    this.personaCooldown = 0;
    this.maxEffects = 40;
    this.player.damageInterceptor = (amount) => this.protectPlayer(amount);
    this.player.onDeath = () => { this.pendingSummon = 0; this.dismissPersona(true); };
    this.player.onEvokerFire = () => this.fireEvoker();
    this.pendingSummon = 0;
  }

  setQuality(preset) {
    this.maxEffects = Math.max(12, Math.floor(preset.particleCap * 0.3));
    while (this.effects.length > this.maxEffects) {
      const effect = this.effects.shift();
      effect.dispose();
    }
  }

  activate(index) {
    if (this.player.isDead || this.player.hp <= 0) return false;
    if (index === 2 && this.persona) {
      this.dismissPersona();
      this.hooks.message('PERSONA DISMISSED');
      return true;
    }
    const config = index === 1 ? { cost: 16, cooldown: 2.4 } : index === 2 ? { cost: 35, cooldown: 9 } : null;
    if (!config || this.cooldowns[index - 1] > 0) return false;
    if (this.energy < config.cost) {
      this.hooks.message('NOT ENOUGH PERSONA ENERGY');
      sfx.deny();
      return false;
    }
    this.energy -= config.cost;
    this.cooldowns[index - 1] = config.cooldown;
    if (index === 1) {
      this.player.playPose('dash', 0.48);
      this.slash();
    } else {
      // Persona 3 style: draw the Evoker, press it to the temple and pull the trigger. Orpheus appears on the shot.
      this.player.playPose('evoker', 1.35);
      this.pendingSummon = 1.5;
      sfx.evokerDraw();
      this.hooks.message('EVOKER...');
    }
    return true;
  }

  update(dt, realDt) {
    this.energy = Math.min(100, this.energy + realDt * 3.2);
    this.cooldowns = this.cooldowns.map((value) => Math.max(0, value - realDt));
    this.personaCooldown = Math.max(0, this.personaCooldown - realDt);
    if (this.pendingSummon > 0) {
      this.pendingSummon -= realDt;
      if (this.pendingSummon <= 0) this.fireEvoker();          // safety net if the animation callback never comes
    }
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const effect = this.effects[i];
      effect.age += realDt;
      effect.update(dt, effect.age);
      if (effect.age >= effect.duration) {
        effect.dispose();
        this.effects.splice(i, 1);
      }
    }
    if (!this.persona) return;
    if (this.player.hp <= 0 || this.player.isDead || this.persona.hp <= 0) {
      this.dismissPersona(true);
      return;
    }
    const guardian = this.persona;
    const follow = this.player.position.clone().add(new THREE.Vector3(-2.2, 0, 0.8));
    guardian.group.position.lerp(follow, 1 - Math.exp(-5.5 * dt));
    guardian.group.position.y = -0.48 + Math.sin(performance.now() * 0.004) * 0.08;
    guardian.attackAnimation = Math.max(0, guardian.attackAnimation - dt);
    this.animateOrpheus(guardian, dt);
    // the hit lands when the lyre comes down, not when the swing starts
    if (guardian.pendingStrike) {
      guardian.pendingStrike.delay -= dt;
      if (guardian.pendingStrike.delay <= 0) {
        const strike = guardian.pendingStrike;
        guardian.pendingStrike = null;
        this.wrathStrike(guardian, strike.target, strike.direction);
      }
    }
    let target = null;
    let targetDistanceSq = 8 * 8;
    for (const ped of this.npcs.pedestrians) {
      if (ped.isDead || !ped.isAttackingPlayer || (ped.officer && this.npcs.wantedLevel <= 0)) continue;
      const distanceSq = ped.position.distanceToSquared(guardian.group.position);
      if (distanceSq < targetDistanceSq) {
        target = { type: 'npc', entity: ped, position: ped.position };
        targetDistanceSq = distanceSq;
      }
    }
    if (this.npcs.wantedLevel > 0) {
      for (const police of this.npcs.police) {
        if (!police.pursuing || police.destroyed || police.disabled) continue;
        const distanceSq = police.group.position.distanceToSquared(guardian.group.position);
        if (distanceSq < targetDistanceSq) {
          target = { type: 'police', entity: police, position: police.group.position };
          targetDistanceSq = distanceSq;
        }
      }
    }
    guardian.attackTimer -= dt;
    if (target) {
      guardian.group.lookAt(target.position.x, guardian.group.position.y, target.position.z);
    } else {
      guardian.group.rotation.y = THREE.MathUtils.damp(guardian.group.rotation.y, this.player.group.rotation.y, 3, dt);
    }
    if (target && guardian.attackTimer <= 0 &&
      this.player.world?.hasLineOfSight(guardian.group.position, target.position.clone().add(new THREE.Vector3(0, 1, 0))) !== false) {
      const direction = target.position.clone().sub(guardian.group.position).setY(0).normalize();
      guardian.attackAnimation = 0.5;
      guardian.pendingStrike = { target, direction, delay: 0.19 };
      guardian.attackTimer = 1.15;
      sfx.tone({ freq: 392, freqEnd: 330, dur: 0.3, type: 'triangle', gain: 0.05 });
    }
  }

  protectPlayer(amount) {
    if (!this.persona || this.persona.hp <= 0) return amount;
    const absorbed = Math.min(this.persona.hp, amount * 0.6);
    this.persona.hp -= absorbed;
    return amount - absorbed;
  }

  // ---------------------------------------------------------------------------------------------
  // Orpheus (Persona 3): slender pale body, dark navy cloak with gold trim, long white hair, and the golden lyre
  // he fights with. Everything is built from primitives and animated procedurally (see animateOrpheus).
  // ---------------------------------------------------------------------------------------------
  buildPersona() {
    const group = new THREE.Group();
    group.name = 'Persona Orpheus';
    const white = new THREE.MeshStandardMaterial({ color: 0xeef1f8, roughness: 0.5, metalness: 0.1, emissive: 0x3b4d66, emissiveIntensity: 0.35 });
    const glow = new THREE.MeshBasicMaterial({ color: 0xaeeeff, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
    const navy = new THREE.MeshStandardMaterial({ color: 0x1a2350, roughness: 0.7, emissive: 0x0b1440, emissiveIntensity: 0.5, side: THREE.DoubleSide });
    const gold = new THREE.MeshStandardMaterial({ color: 0xe8bd5c, metalness: 0.85, roughness: 0.28, emissive: 0x7a5314, emissiveIntensity: 0.55 });
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xfff0b0 });
    const aura = new THREE.MeshBasicMaterial({ color: 0x8fd8ff, transparent: true, opacity: 0.045, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide });
    const mesh = (geometry, material, parent, x = 0, y = 0, z = 0, cast = false) => {
      const object = new THREE.Mesh(geometry, material);
      object.position.set(x, y, z);
      object.castShadow = cast;
      parent.add(object);
      return object;
    };
    const holder = (parent, x = 0, y = 0, z = 0) => {
      const node = new THREE.Group();
      node.position.set(x, y, z);
      parent.add(node);
      return node;
    };
    // a limb segment hanging down from its pivot
    const segment = (parent, material, length, top, bottom) => {
      const geometry = new THREE.CylinderGeometry(top, bottom, length, 8);
      geometry.translate(0, -length / 2, 0);
      return mesh(geometry, material, parent, 0, 0, 0, true);
    };

    const body = holder(group, 0, 1.05, 0);
    mesh(new THREE.SphereGeometry(0.16, 12, 8), navy, body).scale.set(1.15, 0.7, 0.95);
    mesh(new THREE.CylinderGeometry(0.13, 0.16, 0.26, 10), navy, body, 0, 0.14, 0);
    const torso = holder(body, 0, 0.26, 0);
    mesh(new THREE.CylinderGeometry(0.25, 0.15, 0.62, 10), white, torso, 0, 0.31, 0, true).scale.z = 0.72;
    mesh(new THREE.TorusGeometry(0.155, 0.022, 6, 16), gold, torso, 0, 0.02, 0).rotation.x = Math.PI / 2;
    const collar = mesh(new THREE.TorusGeometry(0.17, 0.028, 6, 18), gold, torso, 0, 0.62, 0);
    collar.rotation.x = Math.PI / 2;
    mesh(new THREE.OctahedronGeometry(0.055), glow, torso, 0, 0.36, 0.16);            // chest jewel
    mesh(new THREE.CylinderGeometry(0.07, 0.085, 0.14, 8), white, torso, 0, 0.7, 0);  // neck

    // head: elongated skull, dark visor with glowing eyes, hood, long white hair
    const head = holder(torso, 0, 0.8, 0);
    mesh(new THREE.SphereGeometry(0.15, 14, 10), white, head, 0, 0.16, 0, true).scale.set(0.88, 1.2, 1);
    mesh(new THREE.BoxGeometry(0.22, 0.07, 0.06), navy, head, 0, 0.2, 0.135);
    mesh(new THREE.BoxGeometry(0.05, 0.022, 0.02), eyeMat, head, -0.052, 0.2, 0.168);
    mesh(new THREE.BoxGeometry(0.05, 0.022, 0.02), eyeMat, head, 0.052, 0.2, 0.168);
    const hood = mesh(new THREE.SphereGeometry(0.175, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.62), navy, head, 0, 0.18, -0.02);
    hood.rotation.x = -0.28;
    mesh(new THREE.TorusGeometry(0.17, 0.014, 6, 20, Math.PI), gold, head, 0, 0.2, 0.0).rotation.set(0.1, 0, 0);
    const hair = [];
    for (let i = 0; i < 7; i++) {
      const strand = holder(head, (i - 3) * 0.045, 0.3, -0.13);
      const upper = segment(strand, white, 0.5, 0.022, 0.016);
      const lower = holder(strand, 0, -0.5, 0);
      segment(lower, white, 0.46, 0.016, 0.004);
      strand.rotation.z = (i - 3) * 0.05;
      hair.push({ strand, lower, phase: i * 0.7 });
      void upper;
    }

    // arms: shoulder -> elbow -> wrist, two joints each
    const makeArm = (side) => {
      const shoulder = holder(torso, side * 0.31, 0.58, 0);
      mesh(new THREE.SphereGeometry(0.115, 10, 8), gold, shoulder, 0, 0.02, 0);
      segment(shoulder, white, 0.36, 0.06, 0.05);
      const elbow = holder(shoulder, 0, -0.36, 0);
      mesh(new THREE.SphereGeometry(0.052, 8, 6), gold, elbow);
      segment(elbow, white, 0.34, 0.05, 0.042);
      mesh(new THREE.CylinderGeometry(0.058, 0.05, 0.14, 8), gold, elbow, 0, -0.17, 0);   // gauntlet
      const wrist = holder(elbow, 0, -0.34, 0);
      mesh(new THREE.SphereGeometry(0.058, 8, 6), white, wrist, 0, -0.03, 0);
      return { shoulder, elbow, wrist };
    };
    const armL = makeArm(-1);
    const armR = makeArm(1);

    // legs: he floats, so they trail down, slightly bent
    const makeLeg = (side) => {
      const hip = holder(body, side * 0.1, -0.06, 0);
      segment(hip, white, 0.46, 0.085, 0.06);
      const knee = holder(hip, 0, -0.46, 0);
      mesh(new THREE.SphereGeometry(0.058, 8, 6), gold, knee);
      segment(knee, navy, 0.46, 0.06, 0.04);
      const ankle = holder(knee, 0, -0.46, 0);
      const boot = mesh(new THREE.ConeGeometry(0.045, 0.2, 8), gold, ankle, 0, -0.06, 0.07);
      boot.rotation.x = Math.PI / 2 + 0.5;
      return { hip, knee, ankle };
    };
    const legL = makeLeg(-1);
    const legR = makeLeg(1);

    // cloak: three hanging layers that ripple
    const cloak = [];
    const cloakTop = holder(torso, 0, 0.62, -0.17);
    let parentNode = cloakTop;
    for (let i = 0; i < 4; i++) {
      const joint = holder(parentNode, 0, i === 0 ? 0 : -0.34, 0);
      const width = 0.56 + i * 0.09;
      const panel = mesh(new THREE.BoxGeometry(width, 0.5, 0.02), navy, joint, 0, -0.24, 0, true);
      if (i === 3) mesh(new THREE.BoxGeometry(width, 0.03, 0.03), gold, joint, 0, -0.49, 0);
      cloak.push({ joint, panel, phase: i * 0.9 });
      parentNode = joint;
    }

    // the lyre, carried in the right hand
    const lyre = holder(armR.wrist, 0, -0.06, 0.05);
    const lyreBody = holder(lyre, 0, 0, 0);
    lyreBody.rotation.x = 0.0;
    const sound = mesh(new THREE.SphereGeometry(0.17, 12, 8), gold, lyreBody, 0, 0.14, 0, true);
    sound.scale.set(1, 1.05, 0.38);
    for (const side of [-1, 1]) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.13, 0.2, 0),
        new THREE.Vector3(side * 0.31, 0.5, 0),
        new THREE.Vector3(side * 0.27, 0.86, 0),
        new THREE.Vector3(side * 0.2, 1.05, 0)
      ]);
      mesh(new THREE.TubeGeometry(curve, 16, 0.024, 6, false), gold, lyreBody, 0, 0, 0, true);
    }
    mesh(new THREE.BoxGeometry(0.5, 0.04, 0.04), gold, lyreBody, 0, 1.04, 0);
    mesh(new THREE.SphereGeometry(0.035, 8, 6), gold, lyreBody, -0.2, 1.06, 0);
    mesh(new THREE.SphereGeometry(0.035, 8, 6), gold, lyreBody, 0.2, 1.06, 0);
    for (let i = 0; i < 7; i++) {
      const x = (i - 3) * 0.052;
      mesh(new THREE.BoxGeometry(0.008, 0.84, 0.008), glow, lyreBody, x, 0.62, 0);
    }
    mesh(new THREE.OctahedronGeometry(0.06), glow, lyreBody, 0, 0.14, 0.07);

    // halo disc behind the head and a faint aura shell
    const halo = mesh(new THREE.TorusGeometry(0.34, 0.018, 8, 40), gold, torso, 0, 1.0, -0.3);
    mesh(new THREE.TorusGeometry(0.26, 0.01, 6, 36), glow, halo);
    const shell = mesh(new THREE.SphereGeometry(1, 16, 12), aura, group, 0, 1.45, 0);
    shell.scale.set(0.9, 1.75, 0.9);

    group.scale.setScalar(3);
    this.scene.add(group);
    const materials = [navy, glow, gold, white, eyeMat, aura];
    return {
      group, hp: 140, maxHp: 140, attackTimer: 0.8, attackAnimation: 0, pendingStrike: null, materials,
      halo, swordPivot: lyre, time: 0, spawnAge: 0,
      rig: { body, torso, head, hair, armL, armR, legL, legR, cloak, lyre, lyreBody, glow, shell, gold, white }
    };
  }

  // Idle float + lyre strum, and a three-phase lyre swing: wind-up (lyre raised over the shoulder), strike (lunge and
  // swing across), recover.
  animateOrpheus(guardian, dt) {
    const g = guardian;
    const rig = g.rig;
    g.time += dt;
    const t = g.time;
    const ease = (x) => x * x * (3 - 2 * x);
    const lerp = THREE.MathUtils.lerp;
    // summon: rises out of the floor with a bright flash and a slight overshoot
    let rise = 0;
    let flash = 0;
    if (g.spawnAge < 1) {
      g.spawnAge = Math.min(1, g.spawnAge + dt / 0.95);
      const k = g.spawnAge;
      const e = 1 - Math.pow(1 - k, 3);
      g.group.scale.setScalar(3 * (0.2 + 0.8 * e) * (1 + Math.sin(k * Math.PI) * 0.06));
      rise = -(1 - e) * 1.3;
      flash = (1 - k) * (1 - k);
    }
    rig.gold.emissiveIntensity = 0.55 + flash * 3.2;
    rig.white.emissiveIntensity = 0.35 + flash * 2.4;
    rig.glow.opacity = 0.7 + 0.25 * Math.sin(t * 6) + flash * 0.3;
    rig.shell.scale.set(0.9 + Math.sin(t * 2) * 0.03, 1.75 + Math.sin(t * 1.6) * 0.05, 0.9);

    // idle pose
    let rightShoulder = -0.35 + Math.sin(t * 1.5) * 0.05;
    let rightElbow = 0.55;
    let leftShoulder = -0.75 + Math.sin(t * 1.7) * 0.06;
    let leftElbow = 0.95;
    let twist = Math.sin(t * 0.9) * 0.08;
    let lunge = 0;
    let lean = 0.06 + Math.sin(t * 1.2) * 0.025;
    let lyreTilt = 0.18 + Math.sin(t * 1.5) * 0.04;
    let armSpread = 0.1;
    if (g.attackAnimation > 0) {
      const p = 1 - g.attackAnimation / 0.5;
      if (p < 0.35) {                                   // wind-up
        const k = ease(p / 0.35);
        rightShoulder = lerp(rightShoulder, -2.75, k);
        rightElbow = lerp(rightElbow, 1.5, k);
        leftShoulder = lerp(leftShoulder, -1.3, k);
        twist = lerp(twist, -0.75, k);
        lean = lerp(lean, -0.12, k);
        lyreTilt = lerp(lyreTilt, -0.9, k);
        armSpread = lerp(armSpread, 0.5, k);
      } else if (p < 0.62) {                            // strike
        const k = ease((p - 0.35) / 0.27);
        rightShoulder = lerp(-2.75, -0.25, k);
        rightElbow = lerp(1.5, 0.12, k);
        leftShoulder = lerp(-1.3, -0.4, k);
        twist = lerp(-0.75, 0.6, k);
        lean = lerp(-0.12, 0.42, k);
        lyreTilt = lerp(-0.9, 1.5, k);
        lunge = k * 1.1;
        armSpread = lerp(0.5, 0.05, k);
      } else {                                          // recover
        const k = ease((p - 0.62) / 0.38);
        rightShoulder = lerp(-0.25, rightShoulder, k);
        rightElbow = lerp(0.12, rightElbow, k);
        leftShoulder = lerp(-0.4, leftShoulder, k);
        twist = lerp(0.6, twist, k);
        lean = lerp(0.42, lean, k);
        lyreTilt = lerp(1.5, lyreTilt, k);
        lunge = (1 - k) * 1.1;
        armSpread = lerp(0.05, armSpread, k);
      }
    }
    rig.body.position.set(0, 1.05 + rise + Math.sin(t * 1.8) * 0.06, lunge);
    rig.body.rotation.x = lean;
    rig.torso.rotation.y = twist;
    rig.head.rotation.x = -lean * 0.6 + Math.sin(t * 1.3) * 0.03;
    rig.head.rotation.y = -twist * 0.5;
    rig.armR.shoulder.rotation.set(rightShoulder, 0, -armSpread);
    rig.armR.elbow.rotation.x = -rightElbow;
    rig.armL.shoulder.rotation.set(leftShoulder, 0, armSpread);
    rig.armL.elbow.rotation.x = -leftElbow + Math.sin(t * 9) * 0.07;        // fingers strumming
    rig.lyre.rotation.x = lyreTilt;
    // legs trail below him, loosely bent, swaying with the float
    rig.legL.hip.rotation.x = 0.28 + Math.sin(t * 1.8 + 0.6) * 0.1 - lean * 0.6;
    rig.legL.knee.rotation.x = 0.55;
    rig.legL.ankle.rotation.x = 0.2;
    rig.legR.hip.rotation.x = 0.12 + Math.sin(t * 1.8) * 0.1 - lean * 0.6;
    rig.legR.knee.rotation.x = 0.4;
    rig.legR.ankle.rotation.x = 0.2;
    // cloak and hair stream behind and ripple
    const drag = Math.min(1, Math.abs(lunge) * 0.8);
    rig.cloak.forEach((layer, i) => {
      layer.joint.rotation.x = (i === 0 ? 0.12 : 0.1) + drag * 0.35 + Math.sin(t * 2.2 - layer.phase) * 0.09;
      layer.joint.rotation.z = Math.sin(t * 1.4 + layer.phase) * 0.05;
    });
    rig.hair.forEach((strand) => {
      strand.strand.rotation.x = 0.35 + drag * 0.4 + Math.sin(t * 2.6 + strand.phase) * 0.1;
      strand.lower.rotation.x = 0.2 + Math.sin(t * 3.1 + strand.phase) * 0.18;
    });
    guardian.halo.rotation.z += dt * 0.9;
  }

  summonGuardian() {
    if (this.persona || this.personaCooldown > 0 || this.player.isDead) return false;
    this.persona = this.buildPersona();
    this.persona.group.position.copy(this.player.position).add(new THREE.Vector3(-2.2, -0.48, 0.8));
    this.player.cameraDistanceBonus = 3.4;
    sfx.personaAppear(false);
    for (const [freq, delay] of [[523, 0], [659, 0.08], [784, 0.16], [1047, 0.24]]) sfx.tone({ freq, dur: 0.9, type: 'sine', gain: 0.05, delay, attack: 0.03 });
    this.spawnSummonEffect(this.persona.group.position);
    this.hooks.message('ORPHEUS — PERSONA SUMMONED');
    return true;
  }

  // The trigger is pulled: shatter effect around the head, then the persona is summoned.
  fireEvoker() {
    if (!(this.pendingSummon > 0)) return;
    this.pendingSummon = 0;
    if (this.player.isDead || this.player.hp <= 0) return;
    sfx.evokerShot();
    const head = this.player.position.clone();
    head.y += 1.75;
    this.spawnShatterEffect(head);
    this.hooks.shake();
    this.summonGuardian();
  }

  // glass-like shards bursting out of the head, like the Evoker shot in Persona 3
  spawnShatterEffect(origin) {
    const geometry = new THREE.TetrahedronGeometry(0.16);
    const shards = [];
    const count = 22;
    for (let i = 0; i < count; i++) {
      const material = cyan.clone();
      material.color.setHex(i % 3 === 0 ? 0xffffff : 0x8fdcff);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(origin);
      const angle = Math.random() * Math.PI * 2;
      const lift = (Math.random() - 0.35) * 1.4;
      const speed = 3 + Math.random() * 4.5;
      shards.push({ mesh, material, velocity: new THREE.Vector3(Math.cos(angle) * speed, lift * speed * 0.6, Math.sin(angle) * speed), spin: new THREE.Vector3(Math.random() * 12, Math.random() * 12, Math.random() * 12) });
      mesh.scale.setScalar(0.6 + Math.random() * 1.3);
      this.scene.add(mesh);
    }
    const flashMaterial = cyan.clone();
    flashMaterial.color.setHex(0xe6f7ff);
    const flash = new THREE.Mesh(new THREE.SphereGeometry(0.4, 12, 8), flashMaterial);
    flash.position.copy(origin);
    this.scene.add(flash);
    this.addEffect(0.8, (dt, age) => {
      flash.scale.setScalar(1 + age * 14);
      flashMaterial.opacity = Math.max(0, 0.9 * (1 - age / 0.28));
      for (const shard of shards) {
        shard.velocity.y -= 7 * dt;
        shard.mesh.position.addScaledVector(shard.velocity, dt);
        shard.mesh.rotation.x += shard.spin.x * dt;
        shard.mesh.rotation.y += shard.spin.y * dt;
        shard.mesh.rotation.z += shard.spin.z * dt;
        shard.material.opacity = Math.max(0, 0.95 * (1 - age / 0.8));
      }
    }, () => {
      for (const shard of shards) {
        this.scene.remove(shard.mesh);
        shard.material.dispose();
      }
      geometry.dispose();
      this.scene.remove(flash);
      flash.geometry.dispose();
      flashMaterial.dispose();
    });
  }

  // blue-white shock ring on the ground plus shards flying outward, like an Evoker shot
  spawnSummonEffect(position) {
    const ringMaterial = cyan.clone();
    ringMaterial.color.setHex(0xcfeaff);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 8, 48), ringMaterial);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(position.x, 0.2, position.z);
    this.scene.add(ring);
    this.addEffect(0.85, (dt, age) => {
      ring.scale.setScalar(1 + age * 9);
      ringMaterial.opacity = Math.max(0, 0.95 * (1 - age / 0.85));
    }, () => {
      this.scene.remove(ring);
      ring.geometry.dispose();
      ringMaterial.dispose();
    });
    const pillarMaterial = cyan.clone();
    pillarMaterial.color.setHex(0xe8f6ff);
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.7, 14, 20, 1, true), pillarMaterial);
    pillar.position.set(position.x, 7, position.z);
    this.scene.add(pillar);
    this.addEffect(0.7, (dt, age) => {
      pillar.scale.set(1 - age * 0.6, 1, 1 - age * 0.6);
      pillarMaterial.opacity = Math.max(0, 0.55 * (1 - age / 0.7));
    }, () => {
      this.scene.remove(pillar);
      pillar.geometry.dispose();
      pillarMaterial.dispose();
    });
  }

  dismissPersona(died = false) {
    if (!this.persona) return;
    const guardian = this.persona;
    this.persona = null;
    this.player.cameraDistanceBonus = 0;
    this.personaCooldown = 5;
    this.cooldowns[1] = Math.max(this.cooldowns[1], 5);
    const root = guardian.group;
    const origin = root.position.clone();
    for (let i = 0; i < 10; i++) {
      const mote = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5), guardian.materials[1].clone());
      mote.position.copy(origin).add(new THREE.Vector3((Math.random() - 0.5) * 1.2, 0.5 + Math.random() * 1.7, (Math.random() - 0.5) * 1.2));
      this.scene.add(mote);
      this.addEffect(0.65, (dt, age) => {
        mote.position.y += dt * (0.8 + age);
        mote.material.opacity = 1 - age / 0.65;
      }, () => {
        this.scene.remove(mote);
        mote.geometry.dispose();
        mote.material.dispose();
      });
    }
    this.scene.remove(root);
    root.traverse((object) => object.geometry?.dispose());
    guardian.materials.forEach((material) => material.dispose());
    if (died) this.hooks.message('PERSONA DISSIPATED');
  }

  reset() {
    if (this.persona) {
      const guardian = this.persona;
      this.persona = null;
      this.scene.remove(guardian.group);
      guardian.group.traverse((object) => object.geometry?.dispose());
      guardian.materials.forEach((material) => material.dispose());
    }
    for (const effect of this.effects) effect.dispose();
    this.effects.length = 0;
    this.energy = 100;
    this.cooldowns = [0, 0];
    this.personaCooldown = 0;
    this.pendingSummon = 0;
    this.player.cameraDistanceBonus = 0;
  }

  wrathStrike(guardian, target, direction) {
    const origin = guardian.group.position.clone().addScaledVector(direction, 3.6);
    this.spawnSlashEffect(origin, direction, 0xdff3ff, 1.5);
    sfx.strike(0.9);
    for (const [freq, delay] of [[880, 0], [1175, 0.05], [1568, 0.1]]) sfx.tone({ freq, dur: 0.35, type: 'sine', gain: 0.05, delay });
    const impulse = direction.clone().multiplyScalar(8);
    impulse.y = 3.2;
    if (target.type === 'npc') {
      this.npcs.applyDamageToNPC(target.entity, 52, impulse, { source: 'persona' });
    } else if (target.type === 'police') {
      impulse.y = 0;
      this.vehicles.applyDamageToVehicle(target.entity, 42, impulse, target.entity.group.position, 'persona');
    }
  }

  slash() {
    const direction = new THREE.Vector3(Math.sin(this.player.cameraYaw), 0, -Math.cos(this.player.cameraYaw));
    this.player.dash(direction, 15);
    sfx.dash();
    const origin = this.player.position.clone().addScaledVector(direction, 2.1);
    this.spawnSlashEffect(origin, direction);
    this.npcs.applyDamageToArea(origin, 4.5, 48, 14, { source: 'player' });
    this.vehicles.applyAreaImpulse(origin, 4.8, direction, 16, 14, 0, 'player');
    if (this.player.world?.damageProps(origin, 4.8, 24, 10, 'player')) this.hooks.crime(1, 'player');
    this.hooks.shake();
    this.hooks.message('SLASH');
  }

  spawnSlashEffect(position, direction = new THREE.Vector3(Math.sin(this.player.cameraYaw), 0, -Math.cos(this.player.cameraYaw)), color = 0x4feaff, size = 1) {
    const material = cyan.clone();
    material.color.setHex(color);
    const arc = new THREE.Mesh(new THREE.TorusGeometry(1.05 * size, 0.075 * size, 8, 36, Math.PI * 1.35), material);
    arc.position.copy(position);
    arc.position.y += 1.1;
    arc.rotation.set(0.15, Math.atan2(direction.x, direction.z), Math.PI / 2);
    this.scene.add(arc);
    this.addEffect(0.42, (dt, age) => {
      arc.scale.setScalar(0.7 + age * 2.4);
      material.opacity = Math.max(0, 0.9 * (1 - age / 0.42));
    }, () => {
      this.scene.remove(arc);
      arc.geometry.dispose();
      material.dispose();
    });
    sfx.slash();
  }

  addEffect(duration, update, dispose) {
    if (this.effects.length >= this.maxEffects) {
      dispose();
      return;
    }
    this.effects.push({ age: 0, duration, update, dispose });
  }
}
