import * as THREE from 'three';
import { sfx } from './audio.js?v=2';
import { createHeadBeam, createMuzzleFlash } from './fx.js';

const BEACON_BLUE_BASE = new THREE.Color(0x33404b);
const BEACON_BLUE_ON = new THREE.Color(0x277dff);
const BEACON_BLUE_OFF = new THREE.Color(0x172942);
const BEACON_RED_BASE = new THREE.Color(0x493a3d);
const BEACON_RED_ON = new THREE.Color(0xff334c);
const BEACON_RED_OFF = new THREE.Color(0x39202d);
const skinTones = [0xe8c4a4, 0xc98d68, 0xf0d4bd, 0x8e5e49];
const clothes = [0x385b79, 0x803e54, 0x4e695e, 0x66527f, 0x9b7850, 0x394251];
const geometryCache = new Map();
const smokeGeometry = new THREE.SphereGeometry(1, 6, 4);
const sharedGeometry = (Geometry, ...args) => {
  const key = `${Geometry.name}:${args.join(',')}`;
  if (!geometryCache.has(key)) geometryCache.set(key, new Geometry(...args));
  return geometryCache.get(key);
};

export class NPCSystem {
  constructor(scene, getPlayerPosition, world) {
    this.scene = scene;
    this.getPlayerPosition = getPlayerPosition;
    this.world = world;
    this.pedestrians = [];
    this.police = [];
    this.wantedLevel = 0;
    this.wantedTimer = 0;
    this.gangEventActive = false;
    this.crimeCooldown = 0;
    this.killCount = 0;
    this.chaosCounter = 0;
    this.randomSeed = 301;
    this.projectiles = [];
    this.smokePuffs = [];
    this.simulationRadius = 140;
    this.drawRadius = 190;
    this.activeNPCcap = 40;
    this.activeRagdollCap = 30;
    this.maxProjectiles = 40;
    this.maxSmokePuffs = 22;
    this.simulationRefresh = 0;
  }

  setQuality(preset) {
    this.simulationRadius = preset.simulationRadius;
    this.drawRadius = preset.drawRadius;
    this.activeNPCcap = preset.npcCap;
    this.activeRagdollCap = preset.ragdollCap;
    this.maxProjectiles = preset.projectileCap;
    this.maxSmokePuffs = Math.max(4, Math.floor(preset.particleCap / 8));
    this.simulationRefresh = 0;
    while (this.projectiles.length > this.maxProjectiles) {
      const projectile = this.projectiles.shift();
      this.scene.remove(projectile.mesh, projectile.tracer);
      projectile.mesh.geometry.dispose();
      projectile.mesh.material.dispose();
      projectile.tracer.geometry.dispose();
      projectile.tracer.material.dispose();
    }
    while (this.smokePuffs.length > this.maxSmokePuffs) {
      const puff = this.smokePuffs.shift();
      this.scene.remove(puff.mesh);
      puff.material.dispose();
    }
  }

  random() {
    this.randomSeed = (this.randomSeed * 1664525 + 1013904223) >>> 0;
    return this.randomSeed / 4294967296;
  }

  createPedestrian(x, z, officer = false, gangMember = false) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    const mugger = !officer && !gangMember && this.random() < 0.06;
    const smoker = !officer && !gangMember && !mugger && this.random() < 0.07;
    const gangColors = [0x40202c, 0x552d38, 0x292c3b];
    const outfitColor = officer ? 0x1d2b45 : gangMember ? gangColors[Math.floor(this.random() * gangColors.length)] : mugger ? 0x402c3b : clothes[Math.floor(this.random() * clothes.length)];
    const armed = officer || gangMember || this.random() < 0.09;
    const clothesMat = new THREE.MeshStandardMaterial({ color: outfitColor, roughness: 0.75 });
    const accentMat = new THREE.MeshStandardMaterial({ color: officer ? 0xc3d3e2 : 0x242b37, roughness: 0.72 });
    const skin = new THREE.MeshStandardMaterial({ color: officer ? 0xdfb394 : skinTones[Math.floor(this.random() * skinTones.length)], roughness: 0.8 });
    const hair = new THREE.MeshStandardMaterial({ color: officer ? 0x20232b : [0x25212b, 0x5b3830, 0x332c42][Math.floor(this.random() * 3)], roughness: 0.86 });
    const skinDetail = new THREE.MeshStandardMaterial({ color: 0x342c32, roughness: 0.9 });
    const detailMeshes = [];                       // tiny parts that are hidden on far-away pedestrians
    const add = (parent, geometry, material, position, cast = false) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(position);
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    const limb = (parent, x, y, material, upper, cast = false) => {
      const joint = new THREE.Group();
      joint.position.set(x, y, 0);
      parent.add(joint);
      add(joint, sharedGeometry(THREE.BoxGeometry, upper ? 0.12 : 0.105, upper ? 0.27 : 0.24, 0.13), material, new THREE.Vector3(0, -0.13, 0), cast);
      if (upper) {
        const lower = new THREE.Group();
        lower.position.y = -0.26;
        joint.add(lower);
        add(lower, sharedGeometry(THREE.BoxGeometry, 0.1, 0.25, 0.11), material, new THREE.Vector3(0, -0.12, 0), cast);
        return { upper: joint, lower };
      }
      return { upper: joint, lower: null };
    };
    const addDetail = (...args) => {
      const mesh = add(...args);
      detailMeshes.push(mesh);
      return mesh;
    };
    const hips = add(group, sharedGeometry(THREE.BoxGeometry, 0.32, 0.22, 0.2), accentMat, new THREE.Vector3(0, 0.67, 0), true);
    const torso = add(group, sharedGeometry(THREE.BoxGeometry, 0.43, 0.54, 0.25), clothesMat, new THREE.Vector3(0, 1.02, 0), true);
    addDetail(group, sharedGeometry(THREE.BoxGeometry, 0.11, 0.24, 0.015), accentMat, new THREE.Vector3(0, 1.04, 0.134));
    add(group, sharedGeometry(THREE.CylinderGeometry, 0.065, 0.075, 0.12, 8), skin, new THREE.Vector3(0, 1.36, 0));
    const head = add(group, sharedGeometry(THREE.SphereGeometry, 0.145, 12, 10), skin, new THREE.Vector3(0, 1.52, 0), true);
    add(group, sharedGeometry(THREE.SphereGeometry, 0.15, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.48), officer ? accentMat : hair, new THREE.Vector3(0, 1.57, 0));
    addDetail(group, sharedGeometry(THREE.BoxGeometry, 0.085, 0.025, 0.02), skinDetail, new THREE.Vector3(-0.045, 1.53, 0.132));
    addDetail(group, sharedGeometry(THREE.BoxGeometry, 0.085, 0.025, 0.02), skinDetail, new THREE.Vector3(0.045, 1.53, 0.132));
    const arms = [-1, 1].map((side) => limb(group, side * 0.27, 1.25, clothesMat, true));
    const legs = [-1, 1].map((side) => limb(group, side * 0.105, 0.59, accentMat, true, true));
    for (const leg of legs) {
      add(leg.lower, sharedGeometry(THREE.BoxGeometry, 0.13, 0.085, 0.22), new THREE.MeshStandardMaterial({ color: 0x15191f, roughness: 0.9 }), new THREE.Vector3(0, -0.25, 0.045));
    }
    if (officer) {
      add(group, sharedGeometry(THREE.CylinderGeometry, 0.16, 0.15, 0.09, 12), new THREE.MeshStandardMaterial({ color: 0x172b46, roughness: 0.75 }), new THREE.Vector3(0, 1.68, 0));
      add(group, sharedGeometry(THREE.BoxGeometry, 0.12, 0.08, 0.025), new THREE.MeshStandardMaterial({ color: 0xe9c15c, metalness: 0.5 }), new THREE.Vector3(0, 1.03, 0.14));
    }
    let gun = null;
    let muzzle = null;
    if (armed) {
      const weaponMaterial = new THREE.MeshStandardMaterial({ color: 0x20252c, metalness: 0.72, roughness: 0.32 });
      gun = new THREE.Group();
      const barrel = new THREE.Mesh(sharedGeometry(THREE.BoxGeometry, 0.07, 0.075, 0.34), weaponMaterial);
      barrel.position.set(0, 0.02, 0.08);
      const grip = new THREE.Mesh(sharedGeometry(THREE.BoxGeometry, 0.065, 0.16, 0.09), weaponMaterial);
      grip.position.set(0, -0.07, -0.015);
      gun.add(barrel, grip);
      gun.position.set(0.34, 1.08, 0.12);
      group.add(gun);
      muzzle = createMuzzleFlash();
      muzzle.position.set(0.34, 1.1, 0.34);
      group.add(muzzle);
    }
    if (smoker) {
      const cigarette = new THREE.Mesh(
        sharedGeometry(THREE.BoxGeometry, 0.025, 0.025, 0.16),
        new THREE.MeshStandardMaterial({ color: 0xe7d8bd, emissive: 0x8c4a2d, emissiveIntensity: 0.35 })
      );
      cigarette.position.set(0.37, 1.07, 0.27);
      group.add(cigarette);
    }
    this.scene.add(group);
    const pedestrian = {
      group,
      detailMeshes,
      lodNear: true,
      position: group.position,
      direction: new THREE.Vector3(this.random() - 0.5, 0, this.random() - 0.5).normalize(),
      velocity: new THREE.Vector3(),
      verticalVelocity: 0,
      panic: 0,
      hp: officer ? 140 : 100,
      health: officer ? 140 : 100,
      isDead: false,
      deathAge: 0,
      ragdollSpin: new THREE.Vector3(),
      hostile: officer || gangMember,
      gangMember,
      eventNPC: false,
      mugger,
      mugState: 'idle',
      mugTarget: null,
      mugTimer: 0,
      mugCooldown: 8 + this.random() * 12,
      stolenCash: 0,
      smoker,
      smokeTimer: 1 + this.random() * 3,
      smokePoseTimer: 0,
      armed,
      gun,
      muzzle,
      muzzleTimer: 0,
      attackCooldown: 0,
      aggressionTimer: 0,
      isAttackingPlayer: false,
      fireCooldown: 0.35 + this.random() * 0.7,
      hitTimer: 0,
      phase: this.random() * Math.PI * 2,
      activity: 'walker',
      activityHome: null,
      partner: null,
      chatIndicator: null,
      hips,
      torso,
      head,
      arms,
      legs,
      officer
    };
    this.world?.resolveCircle(pedestrian.position, 0.26, pedestrian.velocity);
    this.pedestrians.push(pedestrian);
    return pedestrian;
  }

  spawnPedestrians(count) {
    const makeChatIndicator = (ped) => {
      const indicator = new THREE.Group();
      const bubbleMaterial = new THREE.MeshBasicMaterial({ color: 0xe9faff, transparent: true, opacity: 0.88, depthWrite: false });
      const dotMaterial = new THREE.MeshBasicMaterial({ color: 0x27758a });
      const bubble = new THREE.Mesh(sharedGeometry(THREE.SphereGeometry, 0.2, 8, 6), bubbleMaterial);
      bubble.scale.set(1.3, 0.82, 0.35);
      bubble.position.y = 2.12;
      indicator.add(bubble);
      for (let i = -1; i <= 1; i++) {
        const dot = new THREE.Mesh(sharedGeometry(THREE.SphereGeometry, 0.035, 6, 4), dotMaterial);
        dot.position.set(i * 0.09, 2.12, 0.11);
        indicator.add(dot);
      }
      ped.group.add(indicator);
      ped.chatIndicator = indicator;
    };
    const roadHalf = (v) => (v === 0 ? 11 : 6);
    const getSidewalkSpawn = (nearCentre = false) => {
      const alongX = this.random() > 0.5;                        // walking along an east-west road
      // nearCentre: the first group of pedestrians is put around the start area so the streets are busy right away
      const fixed = nearCentre ? (Math.floor(this.random() * 3) - 1) * 40 : Math.floor(this.random() * 11 - 5) * 40;     // the road the pavement belongs to (-200..200)
      const blockIndex = nearCentre ? Math.floor(this.random() * 4) - 2 : Math.floor(this.random() * 10 - 5);     // blocks only exist for -5..4
      const start = blockIndex * 40;
      const a0 = start + roadHalf(start);
      const a1 = start + 40 - roadHalf(start + 40);
      const along = (a0 + a1) / 2 + (this.random() - 0.5) * (a1 - a0 - 12);
      const side = (fixed === 0 ? 12.7 : 7.7) * (this.random() > 0.5 ? 1 : -1);
      return alongX ? { x: along, z: fixed + side } : { x: fixed + side, z: along };
    };
    for (let i = 0; i < count;) {
      if (i % 12 === 0 && i + 1 < count) {
        const firstPoint = getSidewalkSpawn();
        const first = this.createPedestrian(firstPoint.x - 0.75, firstPoint.z);
        const second = this.createPedestrian(firstPoint.x + 0.75, firstPoint.z);
        first.activity = second.activity = 'chatting';
        first.partner = second;
        second.partner = first;
        first.direction.set(1, 0, 0);
        second.direction.set(-1, 0, 0);
        makeChatIndicator(first);
        makeChatIndicator(second);
        i += 2;
        continue;
      }
      const point = getSidewalkSpawn(i < 22);
      const pedestrian = this.createPedestrian(point.x, point.z);
      if (i % 10 === 5 && this.world?.robberies.length) {
        const shop = this.world.robberies[Math.floor(i / 10) % this.world.robberies.length];
        pedestrian.activity = i % 20 === 5 ? 'shopkeeper' : 'shopper';
        pedestrian.activityHome = shop.position.clone().add(new THREE.Vector3(-3.2, 0, 2));
        pedestrian.position.copy(pedestrian.activityHome);
        this.world.resolveCircle(pedestrian.position, 0.26, pedestrian.velocity);
      }
      i++;
    }
  }

  reset(pedestrianCount = 180) {
    const disposeGroup = (group) => {
      this.scene.remove(group);
      group.traverse((object) => {
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
        else object.material?.dispose();
      });
    };
    for (const ped of this.pedestrians) disposeGroup(ped.group);
    for (const police of this.police) disposeGroup(police.group);
    for (const projectile of this.projectiles) {
      this.scene.remove(projectile.mesh, projectile.tracer);
      projectile.mesh.geometry.dispose();
      projectile.mesh.material.dispose();
      projectile.tracer.geometry.dispose();
      projectile.tracer.material.dispose();
    }
    this.projectiles.length = 0;
    for (const puff of this.smokePuffs) {
      this.scene.remove(puff.mesh);
      puff.material.dispose();
    }
    this.smokePuffs.length = 0;
    this.pedestrians.length = 0;
    this.police.length = 0;
    this.wantedLevel = 0;
    this.wantedTimer = 0;
    this.gangEventActive = false;
    this.crimeCooldown = 0;
    this.killCount = 0;
    this.chaosCounter = 0;
    this.randomSeed = 301;
    this.spawnPedestrians(pedestrianCount);
  }

  raiseWanted(amount = 1, source = 'world') {
    if (source !== 'player' && source !== 'persona') return false;
    if (this.crimeCooldown > 0) return false;
    const before = this.wantedLevel;
    this.wantedLevel = Math.min(5, this.wantedLevel + THREE.MathUtils.clamp(Math.floor(amount), 1, 2));
    if (this.wantedLevel === before) return false;
    if (this.wantedLevel > before) sfx.wantedUp();
    this.wantedTimer = 60;
    this.crimeCooldown = 3.5;
    this.syncPolice();
    return true;
  }

  getActiveNPCs() {
    return this.pedestrians.filter((ped) => !ped.isDead && ped.hp > 0);
  }

  applyDamageToNPC(npc, damage, knockbackVel = new THREE.Vector3(), options = {}) {
    if (!npc || npc.isDead || damage <= 0) return false;
    const source = options.source ?? 'world';
    if (damage >= 12 && (source === 'player' || source === 'persona')) this.raiseWanted(1, source);
    npc.hp = Math.max(0, npc.hp - damage);
    npc.health = npc.hp;
    npc.hitTimer = 0.35;
    sfx.npcHit(npc.hp === 0);
    npc.panic = Math.max(npc.panic, 2.5);
    npc.velocity.x += knockbackVel.x;
    npc.velocity.z += knockbackVel.z;
    npc.verticalVelocity = Math.max(npc.verticalVelocity, knockbackVel.y);
    if (npc.hp === 0) {
      npc.isDead = true;
      npc.panic = 0;
      npc.deathAge = 0;
      npc.velocity.multiplyScalar(0.72);
      npc.ragdollSpin.set(
        knockbackVel.z * 0.18 + (this.random() - 0.5) * 2,
        (this.random() - 0.5) * 3,
        -knockbackVel.x * 0.18 + (this.random() - 0.5) * 2
      );
      npc.group.rotation.x = (this.random() - 0.5) * 0.6;
      npc.group.rotation.z = (this.random() - 0.5) * 0.7;
      npc.group.traverse((object) => {
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (!material) continue;
          material.transparent = true;
          material.depthWrite = false;
        }
      });
      npc.group.userData.defeated = true;
      this.killCount++;
      this.chaosCounter++;
      this.panicAt(npc.position, 16, 8, 0);
    }
    return true;
  }

  applyDamageToArea(origin, radius, damage, knockback = 12, options = {}) {
    let hitCount = 0;
    for (const npc of this.getActiveNPCs()) {
      const offset = npc.position.clone().sub(origin);
      const distance = offset.length();
      if (distance > radius) continue;
      const falloff = Math.max(options.damageFloor ?? 0.15, 1 - distance / radius);
      const direction = distance > 0.05 ? offset.normalize() : new THREE.Vector3(1, 0, 0);
      direction.y = 0;
      direction.normalize();
      const impulse = direction.multiplyScalar(knockback * falloff);
      impulse.y = 2.4 + knockback * 0.28 * falloff;
      if (this.applyDamageToNPC(npc, damage * falloff, impulse, options)) hitCount++;
    }
    return hitCount;
  }

  panicAt(origin, radius, force = 10, damage = 0, exclude = null, source = 'world') {
    for (const ped of this.pedestrians) {
      if (ped.isDead || ped === exclude) continue;
      const offset = ped.position.clone().sub(origin);
      const distance = offset.length();
      if (distance > radius) continue;
      const wasCalm = ped.panic <= 0;
      const away = distance > 0.05 ? offset.normalize() : new THREE.Vector3(1, 0, 0);
      const amount = force * (1 - distance / radius);
      ped.direction.copy(away);
      const knockback = away.clone().multiplyScalar(amount);
      knockback.y = amount * 0.7;
      ped.panic = Math.max(ped.panic, 4 + amount * 0.15);
      if (wasCalm && !ped.officer) sfx.scream(ped.position.distanceTo(this.getPlayerPosition()), 0.8 + amount / Math.max(1, force) * 0.2);
      if (damage > 0) this.applyDamageToNPC(ped, damage * (1 - distance / radius), knockback, { source });
      else {
        ped.velocity.add(knockback);
        ped.verticalVelocity += knockback.y;
      }
    }
  }

  updateMugger(mugger, dt, playerPosition) {
    mugger.mugCooldown = Math.max(0, mugger.mugCooldown - dt);
    if (mugger.panic > 0 || this.wantedLevel > 0) {
      mugger.mugState = 'idle';
      mugger.mugTarget = null;
      return false;
    }
    if (mugger.mugState === 'idle') {
      if (mugger.mugCooldown > 0) return false;
      let closest = 10 * 10;
      for (const candidate of this.pedestrians) {
        if (candidate === mugger || candidate.isDead || candidate.officer || candidate.mugger ||
          candidate.hostile || candidate.hasBeenMugged || !candidate.simActive) continue;
        const distanceSq = candidate.position.distanceToSquared(mugger.position);
        if (distanceSq < closest) {
          closest = distanceSq;
          mugger.mugTarget = candidate;
        }
      }
      if (!mugger.mugTarget) {
        mugger.mugCooldown = 3;
        return false;
      }
      mugger.mugState = 'approach';
    }

    const victim = mugger.mugTarget;
    if (!victim || victim.isDead || victim.hasBeenMugged) {
      mugger.mugState = 'idle';
      mugger.mugTarget = null;
      mugger.mugCooldown = 8;
      return false;
    }
    const towardVictim = victim.position.clone().sub(mugger.position).setY(0);
    const distance = towardVictim.length();
    if (mugger.mugState === 'approach') {
      if (distance > 1.65) {
        mugger.direction.copy(towardVictim.normalize());
        mugger.velocity.x = THREE.MathUtils.damp(mugger.velocity.x, mugger.direction.x * 1.8, 5, dt);
        mugger.velocity.z = THREE.MathUtils.damp(mugger.velocity.z, mugger.direction.z * 1.8, 5, dt);
      } else {
        mugger.mugState = 'intimidate';
        mugger.mugTimer = 1.6;
        victim.hasBeenMugged = true;
        victim.panic = Math.max(victim.panic, 5);
        victim.direction.copy(victim.position).sub(mugger.position).setY(0).normalize();
        this.panicAt(victim.position, 8, 5, 0, mugger, 'npc');
        mugger.stolenCash += 30 + Math.floor(this.random() * 71);
      }
      return true;
    }
    if (mugger.mugState === 'intimidate') {
      mugger.velocity.x = THREE.MathUtils.damp(mugger.velocity.x, 0, 8, dt);
      mugger.velocity.z = THREE.MathUtils.damp(mugger.velocity.z, 0, 8, dt);
      mugger.direction.copy(towardVictim.normalize());
      victim.panic = Math.max(victim.panic, 3.5);
      mugger.mugTimer -= dt;
      if (mugger.mugTimer <= 0) {
        const force = towardVictim.clone().normalize().multiplyScalar(-2.2);
        force.y = 0.8;
        this.applyDamageToNPC(victim, 8, force, { source: 'npc' });
        mugger.mugState = 'flee';
        mugger.mugTimer = 2.4;
      }
      return true;
    }
    if (mugger.mugState === 'flee') {
      mugger.direction.copy(mugger.position).sub(victim.position).setY(0).normalize();
      mugger.velocity.x = THREE.MathUtils.damp(mugger.velocity.x, mugger.direction.x * 4.8, 5, dt);
      mugger.velocity.z = THREE.MathUtils.damp(mugger.velocity.z, mugger.direction.z * 4.8, 5, dt);
      mugger.mugTimer -= dt;
      if (mugger.mugTimer <= 0) {
        mugger.mugState = 'idle';
        mugger.mugTarget = null;
        mugger.mugCooldown = 24 + this.random() * 18;
      }
      return true;
    }
    return false;
  }

  spawnSmokePuff(ped) {
    if (this.smokePuffs.length >= this.maxSmokePuffs) return;
    const material = new THREE.MeshBasicMaterial({
      color: 0xc3d3d9,
      transparent: true,
      opacity: 0.22,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(smokeGeometry, material);
    mesh.scale.setScalar(0.11);
    mesh.position.set(ped.position.x + 0.28, ped.position.y + 2.05, ped.position.z + 0.16);
    this.scene.add(mesh);
    this.smokePuffs.push({ mesh, material, age: 0, duration: 1.35, velocity: 0.32 });
  }

  updateSmokePuffs(dt, playerPosition) {
    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const puff = this.smokePuffs[i];
      puff.age += dt;
      if (puff.age >= puff.duration) {
        this.scene.remove(puff.mesh);
        puff.material.dispose();
        this.smokePuffs.splice(i, 1);
        continue;
      }
      puff.mesh.position.y += puff.velocity * dt;
      puff.mesh.scale.multiplyScalar(1 + dt * 0.65);
      puff.material.opacity = 0.22 * (1 - puff.age / puff.duration);
      puff.mesh.visible = puff.mesh.position.distanceToSquared(playerPosition) <= this.drawRadius * this.drawRadius;
    }
  }

  ejectDriver(origin, direction) {
    const side = direction.clone().setY(0).normalize().multiplyScalar(-1.35);
    const driver = this.createPedestrian(origin.x + side.x, origin.z + side.z);
    driver.direction.copy(side).normalize();
    driver.velocity.copy(driver.direction).multiplyScalar(5);
    driver.panic = 7;
    return driver;
  }

  createPoliceCar() {
    const group = new THREE.Group();
    const body = new THREE.Mesh(sharedGeometry(THREE.BoxGeometry, 2, 1, 4.7), new THREE.MeshStandardMaterial({ color: 0x182b48, metalness: 0.4, roughness: 0.45 }));
    body.position.y = 0.72;
    body.castShadow = true;
    group.add(body);
    const roof = new THREE.Mesh(sharedGeometry(THREE.BoxGeometry, 1.6, 0.55, 2.2), new THREE.MeshStandardMaterial({ color: 0x26374a, roughness: 0.42 }));
    roof.position.set(0, 1.38, -0.15);
    roof.castShadow = true;
    group.add(roof);
    for (const x of [-0.5, 0.5]) {
      const beacon = new THREE.Mesh(sharedGeometry(THREE.BoxGeometry, 0.3, 0.13, 0.2), new THREE.MeshBasicMaterial({ color: x < 0 ? 0x2586ff : 0xff354b }));
      beacon.position.set(x, 1.7, -0.1);
      group.add(beacon);
    }
    const headlights = [];
    for (const x of [-0.58, 0.58]) {
      const headlight = createHeadBeam(x, 2.34, 40);
      group.add(headlight);
      headlights.push(headlight);
    }
    const wheels = [];
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x11151a });
    for (const x of [-1, 1]) for (const z of [-1.4, 1.4]) {
      const wheel = new THREE.Mesh(sharedGeometry(THREE.CylinderGeometry, 0.36, 0.36, 0.22, 12), wheelMat);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, 0.39, z);
      group.add(wheel);
      wheels.push(wheel);
    }
    this.scene.add(group);
    return {
      group,
      wheels,
      headlights,
      velocity: new THREE.Vector3(),
      impulse: new THREE.Vector3(),
      verticalVelocity: 0,
      phase: this.random() * 6,
      officerSpawned: false,
      police: true,
      hp: 380,
      maxHp: 380,
      isDestroyed: false,
      destroyed: false,
      respawnTimer: 0,
      collisionCooldown: 0,
      playerHitCooldown: 0,
      dimensions: { width: 2, length: 4.7 },
      length: 4.7
    };
  }

  syncPolice() {
    this.police = this.police.filter((police) => !police.disabled);
    const desired = Math.min(3, Math.ceil(this.wantedLevel / 2));
    while (this.police.length < desired) {
      const car = this.createPoliceCar();
      const player = this.getPlayerPosition();
      const distance = 120 + this.random() * 20;
      const limit = (this.world?.bounds ?? 185) - 8;
      let spawnX = player.x;
      let spawnZ = player.z;
      let foundSpawn = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        const angle = this.random() * Math.PI * 2;
        const x = player.x + Math.cos(angle) * distance;
        const z = player.z + Math.sin(angle) * distance;
        if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
        spawnX = x;
        spawnZ = z;
        foundSpawn = true;
        break;
      }
      if (!foundSpawn) {
        const towardCenter = Math.atan2(-player.z, -player.x);
        spawnX = THREE.MathUtils.clamp(player.x + Math.cos(towardCenter) * distance, -limit, limit);
        spawnZ = THREE.MathUtils.clamp(player.z + Math.sin(towardCenter) * distance, -limit, limit);
      }
      car.group.position.set(spawnX, 0, spawnZ);
      this.police.push(car);
    }

    while (this.police.length > desired) {
      const removed = this.police.pop();
      this.scene.remove(removed.group);
      removed.group.traverse((object) => {
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
        else object.material?.dispose();
      });
    }
    this.vehicleSystem?.updateLights();
  }

  startGangEvent(playerPosition) {
    const firstEventPedestrian = this.pedestrians.length;
    this.spawnPedestrians(8);
    for (let i = firstEventPedestrian; i < this.pedestrians.length; i++) this.pedestrians[i].eventNPC = true;
    const limit = (this.world?.bounds ?? 185) - 10;
    for (let gang = 0; gang < 2; gang++) {
      const angle = this.random() * Math.PI * 2;
      const distance = 30 + this.random() * 18;
      const centerX = playerPosition.x + Math.cos(angle) * distance;
      const centerZ = playerPosition.z + Math.sin(angle) * distance;
      for (let i = 0; i < 3; i++) {
        const x = THREE.MathUtils.clamp(centerX + (this.random() - 0.5) * 5, -limit, limit);
        const z = THREE.MathUtils.clamp(centerZ + (this.random() - 0.5) * 5, -limit, limit);
        const member = this.createPedestrian(x, z, false, true);
        member.eventNPC = true;
        this.world?.resolveCircle(member.position, 0.26, member.velocity);
      }
    }
  }

  removeGangEventPedestrians() {
    for (let i = this.pedestrians.length - 1; i >= 0; i--) {
      const ped = this.pedestrians[i];
      if (!ped.eventNPC) continue;
      this.scene.remove(ped.group);
      ped.group.traverse((object) => {
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
        else object.material?.dispose();
      });
      this.pedestrians.splice(i, 1);
    }
  }

  fireAtPlayer(ped, player) {
    if (this.projectiles.length >= this.maxProjectiles) return false;
    const origin = ped.position.clone().add(new THREE.Vector3(0, 1.25, 0));
    const target = player.position.clone().add(new THREE.Vector3(0, player.isDriving ? 0.75 : 1.05, 0));
    const distance = origin.distanceTo(target);
    if (distance > 32 || !this.world?.hasLineOfSight(origin, target)) return false;
    const direction = target.sub(origin).normalize();
    direction.x += (this.random() - 0.5) * 0.025;
    direction.y += (this.random() - 0.5) * 0.02;
    direction.z += (this.random() - 0.5) * 0.025;
    direction.normalize();
    const velocity = direction.multiplyScalar(72);
    const material = new THREE.MeshBasicMaterial({ color: 0xffcc66, transparent: true, opacity: 0.95 });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.055, 6, 5), material);
    mesh.position.copy(origin);
    const lineMaterial = new THREE.LineBasicMaterial({ color: 0xffe3a1, transparent: true, opacity: 0.8 });
    const tracerGeometry = new THREE.BufferGeometry();
    const positions = new Float32Array(6);
    positions.set([origin.x, origin.y, origin.z, origin.x, origin.y, origin.z]);
    tracerGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const tracer = new THREE.Line(tracerGeometry, lineMaterial);
    this.scene.add(mesh, tracer);
    this.projectiles.push({ mesh, tracer, positions, position: origin.clone(), velocity, age: 0, damage: ped.officer ? 9 : 7 });
    ped.fireCooldown = 0.78 + this.random() * 0.34;
    ped.aggressionTimer = Math.max(ped.aggressionTimer, 3.2);
    ped.isAttackingPlayer = true;
    ped.muzzleTimer = 0.075;
    if (ped.muzzle) ped.muzzle.intensity = 5;
    sfx.gunshot(distance);
    this.panicAt(ped.position, 12, 4, 0, ped);
    return true;
  }

  updateProjectiles(dt, player) {
    const pointSegmentDistance = (point, start, end) => {
      const segment = end.clone().sub(start);
      const t = segment.lengthSq() > 0 ? THREE.MathUtils.clamp(point.clone().sub(start).dot(segment) / segment.lengthSq(), 0, 1) : 0;
      return point.distanceTo(start.addScaledVector(segment, t));
    };
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const projectile = this.projectiles[i];
      const previous = projectile.position.clone();
      projectile.position.addScaledVector(projectile.velocity, dt);
      projectile.age += dt;
      projectile.mesh.position.copy(projectile.position);
      const trailStart = projectile.position.clone().addScaledVector(projectile.velocity, -0.12);
      projectile.positions.set([trailStart.x, trailStart.y, trailStart.z, projectile.position.x, projectile.position.y, projectile.position.z]);
      projectile.tracer.geometry.attributes.position.needsUpdate = true;
      const target = player && !player.isDead
        ? player.position.clone().add(new THREE.Vector3(0, player.isDriving ? 0.75 : 1.05, 0))
        : null;
      const hitPlayer = target && pointSegmentDistance(target, previous, projectile.position) < 0.72;
      const blocked = this.world && !this.world.hasLineOfSight(previous, projectile.position);
      if (hitPlayer || blocked || projectile.age > 1.6) {
        if (hitPlayer) {
          const impulse = projectile.velocity.clone().normalize().multiplyScalar(2.4);
          impulse.y = 0.8;
          if (player.isDriving && this.vehicleSystem?.activeVehicle) {
            this.vehicleSystem.damageVehicle(this.vehicleSystem.activeVehicle, projectile.damage * 1.4, undefined, 'police');
          } else {
            player.damage(projectile.damage, impulse);
          }
          sfx.bulletHit();
        } else if (blocked) {
          sfx.bulletHit();
        }
        this.scene.remove(projectile.mesh, projectile.tracer);
        projectile.mesh.geometry.dispose();
        projectile.mesh.material.dispose();
        projectile.tracer.geometry.dispose();
        projectile.tracer.material.dispose();
        this.projectiles.splice(i, 1);
      }
    }
  }

  update(dt, playerPosition, player = null) {
    this.player = player;
    const gangEventActive = this.world?.timeOfDay < 3;
    if (gangEventActive !== this.gangEventActive) {
      this.gangEventActive = gangEventActive;
      if (gangEventActive) this.startGangEvent(playerPosition);
      else this.removeGangEventPedestrians();
    }
    this.crimeCooldown = Math.max(0, this.crimeCooldown - dt);
    this.simulationRefresh -= dt;
    if (this.simulationRefresh <= 0) {
      this.simulationRefresh = 0.35;
      const living = [];
      const ragdolls = [];
      const drawCandidates = [];
      for (const ped of this.pedestrians) {
        const distanceSq = ped.position.distanceToSquared(playerPosition);
        ped.distanceToPlayerSq = distanceSq;
        if (distanceSq <= this.drawRadius * this.drawRadius) drawCandidates.push(ped);
        if (distanceSq > this.simulationRadius * this.simulationRadius) continue;
        if (ped.isDead) ragdolls.push(ped);
        else living.push(ped);
      }
      living.sort((a, b) => a.distanceToPlayerSq - b.distanceToPlayerSq);
      ragdolls.sort((a, b) => a.distanceToPlayerSq - b.distanceToPlayerSq);
      drawCandidates.sort((a, b) => a.distanceToPlayerSq - b.distanceToPlayerSq);
      const active = new Set(living.slice(0, this.activeNPCcap));
      const activeRagdolls = new Set(ragdolls.slice(0, this.activeRagdollCap));
      const drawn = new Set(drawCandidates.slice(0, this.activeNPCcap + this.activeRagdollCap));
      for (const ped of this.pedestrians) {
        ped.simActive = active.has(ped);
        ped.ragdollActive = activeRagdolls.has(ped);
        ped.group.visible = drawn.has(ped);
        if (ped.group.visible) {
          const near = ped.distanceToPlayerSq < 2500;       // 50 m: beyond that faces / badges are invisible anyway
          if (ped.lodNear !== near) {
            ped.lodNear = near;
            for (const mesh of ped.detailMeshes) mesh.visible = near;
          }
        }
      }
    }
    if (this.wantedLevel > 0) {
      const policeNearby = this.police.some((police) =>
        !police.disabled && !police.destroyed && police.group.position.distanceToSquared(playerPosition) < 100 * 100
      );
      if (policeNearby) this.wantedTimer = 60;
      else this.wantedTimer = Math.max(0, this.wantedTimer - dt);
      if (this.wantedTimer === 0) {
        this.wantedLevel = 0;
        this.syncPolice();
      }
    }
    for (let pedIndex = this.pedestrians.length - 1; pedIndex >= 0; pedIndex--) {
      const ped = this.pedestrians[pedIndex];
      if (ped.isDead) {
        ped.deathAge += dt;
        if (!ped.ragdollActive) {
          if (ped.deathAge >= 7) {
            this.scene.remove(ped.group);
            ped.group.traverse((object) => {
              if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
              else object.material?.dispose();
            });
            this.pedestrians.splice(pedIndex, 1);
          }
          continue;
        }
        ped.position.x += ped.velocity.x * dt;
        ped.position.z += ped.velocity.z * dt;
        ped.velocity.x *= Math.exp(-2.2 * dt);
        ped.velocity.z *= Math.exp(-2.2 * dt);
        ped.verticalVelocity -= 18 * dt;
        ped.position.y += ped.verticalVelocity * dt;
        if (ped.position.y < 0) {
          ped.position.y = 0;
          if (ped.verticalVelocity < -1) ped.verticalVelocity *= -0.2;
          else ped.verticalVelocity = 0;
          ped.velocity.x *= Math.exp(-4.5 * dt);
          ped.velocity.z *= Math.exp(-4.5 * dt);
        }
        ped.group.rotation.x += ped.ragdollSpin.x * dt;
        ped.group.rotation.y += ped.ragdollSpin.y * dt;
        ped.group.rotation.z += ped.ragdollSpin.z * dt;
        ped.ragdollSpin.multiplyScalar(Math.exp(-2.6 * dt));
        if (ped.deathAge > 4) {
          const opacity = Math.max(0, 1 - (ped.deathAge - 4) / 3);
          ped.group.traverse((object) => {
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            for (const material of materials) if (material) material.opacity = opacity;
          });
        }
        if (ped.deathAge >= 7) {
          this.scene.remove(ped.group);
          ped.group.traverse((object) => {
            if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
            else object.material?.dispose();
          });
          this.pedestrians.splice(pedIndex, 1);
        }
        continue;
      }
      if (!ped.simActive) continue;
      ped.phase += dt * (ped.panic > 0 ? 10 : 5);
      ped.panic = Math.max(0, ped.panic - dt);
      ped.hitTimer = Math.max(0, ped.hitTimer - dt);
      ped.fireCooldown = Math.max(0, ped.fireCooldown - dt);
      ped.muzzleTimer = Math.max(0, ped.muzzleTimer - dt);
      if (ped.muzzle && ped.muzzleTimer === 0) ped.muzzle.intensity = 0;
      const mugging = ped.mugger && this.updateMugger(ped, dt, playerPosition);
      const smoking = ped.smoker && !mugging && ped.panic <= 0 && this.wantedLevel === 0;
      if (ped.smoker) {
        ped.smokeTimer -= dt;
        ped.smokePoseTimer = Math.max(0, ped.smokePoseTimer - dt);
        if (smoking && ped.smokeTimer <= 0) {
          ped.smokePoseTimer = 0.8;
          ped.smokeTimer = 2.8 + this.random() * 2.8;
          this.spawnSmokePuff(ped);
        }
      }
      if (ped.chatIndicator) {
        const openHours = this.world?.timeOfDay >= 7 && this.world?.timeOfDay < 23;
        ped.chatIndicator.visible = Boolean(openHours && ped.panic <= 0 && this.wantedLevel === 0);
        ped.chatIndicator.position.y = Math.sin(ped.phase * 0.2) * 0.025;
      }
      if (!ped.officer && ped.armed && (ped.gangMember || this.wantedLevel >= 3 || this.chaosCounter >= 4)) ped.hostile = true;
      if (ped.panic <= 0 && this.random() < dt * 0.18) {
        ped.direction.set(this.random() - 0.5, 0, this.random() - 0.5).normalize();
      }
      const socializing = !mugging && ped.activity === 'chatting' && ped.partner && !ped.partner.isDead && ped.panic <= 0 && this.wantedLevel === 0;
      const shopkeeping = !mugging && ped.activity === 'shopkeeper' && ped.panic <= 0 && this.wantedLevel === 0;
      const targetSpeed = ped.health <= 0 ? 0 : (ped.panic > 0 ? 5.2 : socializing || shopkeeping || smoking ? 0 : 1.1);
      if (socializing) {
        ped.direction.copy(ped.partner.position).sub(ped.position).setY(0).normalize();
        ped.velocity.x = THREE.MathUtils.damp(ped.velocity.x, 0, 8, dt);
        ped.velocity.z = THREE.MathUtils.damp(ped.velocity.z, 0, 8, dt);
      } else if (shopkeeping) {
        ped.velocity.x = THREE.MathUtils.damp(ped.velocity.x, 0, 8, dt);
        ped.velocity.z = THREE.MathUtils.damp(ped.velocity.z, 0, 8, dt);
        if (ped.activityHome) ped.direction.copy(ped.activityHome).sub(ped.position).setY(0).normalize();
      }
      ped.attackCooldown = Math.max(0, ped.attackCooldown - dt);
      ped.aggressionTimer = Math.max(0, ped.aggressionTimer - dt);
      ped.isAttackingPlayer = ped.aggressionTimer > 0;
      if (mugging) {
        // Mugging state sets its own approach, stop, and escape velocities above.
      } else if (ped.hostile && ped.armed && (this.wantedLevel > 0 || (ped.gangMember && this.gangEventActive)) && player && !player.isDead) {
        const towardPlayer = playerPosition.clone().sub(ped.position).setY(0);
        const distance = towardPlayer.length();
        if (distance > 0.01) ped.direction.copy(towardPlayer).normalize();
        if (distance > 14) {
          ped.velocity.x = THREE.MathUtils.damp(ped.velocity.x, ped.direction.x * 2.2, 5, dt);
          ped.velocity.z = THREE.MathUtils.damp(ped.velocity.z, ped.direction.z * 2.2, 5, dt);
        } else if (distance > 2.2) {
          ped.velocity.x = THREE.MathUtils.damp(ped.velocity.x, 0, 7, dt);
          ped.velocity.z = THREE.MathUtils.damp(ped.velocity.z, 0, 7, dt);
          if (ped.fireCooldown <= 0 && !this.fireAtPlayer(ped, player)) ped.fireCooldown = 0.22;
        } else {
          ped.velocity.x = THREE.MathUtils.damp(ped.velocity.x, 0, 8, dt);
          ped.velocity.z = THREE.MathUtils.damp(ped.velocity.z, 0, 8, dt);
          if (ped.attackCooldown <= 0 && player) {
            const knockback = ped.direction.clone().multiplyScalar(5);
            knockback.y = 2.7;
            player.damage(9, knockback);
            ped.aggressionTimer = 3.2;
            ped.isAttackingPlayer = true;
            ped.attackCooldown = 1.15;
          }
        }
      } else if (!ped.officer && !ped.hostile && this.wantedLevel > 0) {
        const awayFromPlayer = ped.position.clone().sub(playerPosition).setY(0);
        if (awayFromPlayer.length() < 24) ped.direction.copy(awayFromPlayer.normalize());
        ped.velocity.x = THREE.MathUtils.damp(ped.velocity.x, ped.direction.x * Math.max(targetSpeed, 2.6), 4, dt);
        ped.velocity.z = THREE.MathUtils.damp(ped.velocity.z, ped.direction.z * Math.max(targetSpeed, 2.6), 4, dt);
      } else {
        ped.velocity.x = THREE.MathUtils.damp(ped.velocity.x, ped.direction.x * targetSpeed, 5, dt);
        ped.velocity.z = THREE.MathUtils.damp(ped.velocity.z, ped.direction.z * targetSpeed, 5, dt);
      }
      ped.position.x += ped.velocity.x * dt;
      ped.position.z += ped.velocity.z * dt;
      this.world?.resolveCircle(ped.position, 0.26, ped.velocity);
      if (ped.verticalVelocity > 0 || ped.position.y > 0) {
        ped.verticalVelocity -= 18 * dt;
        ped.position.y = Math.max(0, ped.position.y + ped.verticalVelocity * dt);
        if (ped.position.y === 0) ped.verticalVelocity = 0;
      }
      const limit = (this.world?.bounds ?? 185) - 8;
      ped.position.x = THREE.MathUtils.clamp(ped.position.x, -limit, limit);
      ped.position.z = THREE.MathUtils.clamp(ped.position.z, -limit, limit);
      ped.group.rotation.y = Math.atan2(ped.direction.x, ped.direction.z);
      const stride = ped.isDead ? 0 : Math.sin(ped.phase) * (ped.panic > 0 || ped.hostile ? 0.72 : 0.38);
      ped.legs[0].upper.rotation.x = stride;
      ped.legs[1].upper.rotation.x = -stride;
      ped.legs[0].lower.rotation.x = Math.max(0, -stride) * 0.9;
      ped.legs[1].lower.rotation.x = Math.max(0, stride) * 0.9;
      ped.arms[0].upper.rotation.x = -stride * 0.58;
      ped.arms[1].upper.rotation.x = stride * 0.58;
      ped.arms[0].lower.rotation.x = -0.12 + Math.max(0, stride) * 0.35;
      ped.arms[1].lower.rotation.x = -0.12 + Math.max(0, -stride) * 0.35;
      if (socializing || shopkeeping) {
        ped.arms[0].upper.rotation.z = Math.sin(ped.phase * 0.55) * 0.28;
        ped.arms[1].upper.rotation.z = -Math.sin(ped.phase * 0.42) * 0.2;
      } else if (smoking && ped.smokePoseTimer > 0) {
        ped.arms[1].upper.rotation.x = -0.8;
        ped.arms[1].lower.rotation.x = -0.9;
        ped.head.rotation.x = -0.08;
        ped.torso.rotation.z = Math.sin(ped.phase * 0.3) * 0.015;
      } else {
        ped.arms[0].upper.rotation.z = 0;
        ped.arms[1].upper.rotation.z = 0;
        ped.head.rotation.x = 0;
        ped.torso.rotation.z = 0;
      }
      ped.torso.rotation.x = ped.hitTimer > 0 ? -0.28 : (ped.panic > 0 ? -0.12 : 0);
      ped.hips.position.y = 0.67 + (!ped.isDead ? Math.abs(Math.sin(ped.phase * 2)) * (ped.panic > 0 ? 0.045 : 0.02) : 0);
      ped.group.rotation.z = THREE.MathUtils.damp(ped.group.rotation.z, 0, 5, dt);
      if (ped.panic <= 0 && ped.position.distanceTo(playerPosition) > 65) {
        ped.position.lerp(new THREE.Vector3((this.random() - 0.5) * 230, 0, (this.random() - 0.5) * 230), dt * 0.025);
      }
    }
    this.updateSmokePuffs(dt, playerPosition);
    this.updateProjectiles(dt, player);
    for (let policeIndex = 0; policeIndex < this.police.length; policeIndex++) {
      const police = this.police[policeIndex];
      if (police.destroyed || police.disabled) {
        if (police.destroyed) {
          police.respawnTimer -= dt;
          if (police.respawnTimer <= 0) {
            const replacement = this.createPoliceCar();
            replacement.group.position.copy(police.group.position);
            replacement.group.rotation.y = police.group.rotation.y;
            this.scene.remove(police.group);
            this.police[policeIndex] = replacement;
            this.vehicleSystem?.updateLights();
          }
        }
        continue;
      }
      police.collisionCooldown = Math.max(0, police.collisionCooldown - dt);
      const toPlayer = playerPosition.clone().sub(police.group.position);
      toPlayer.y = 0;
      const distance = toPlayer.length();
      police.pursuing = this.wantedLevel > 0 && distance < 140;
      if (!this.vehicleSystem?.isSimulated(police)) continue;
      if (distance > 0.1) {
        const direction = toPlayer.normalize();
        const speed = 5 + this.wantedLevel * 1.25;
        police.group.position.addScaledVector(direction, speed * dt);
        police.impulse.multiplyScalar(Math.max(0, 1 - dt * 2.2));
        police.group.position.addScaledVector(police.impulse, dt);
        this.vehicleSystem?.updateAirborne(police, dt);
        police.group.rotation.y = Math.atan2(direction.x, direction.z);
        police.velocity.copy(direction).multiplyScalar(speed).add(police.impulse);
        if (this.world?.resolveVehicle(police.group.position, 1.05, 2.4, police.group.rotation.y, police.velocity)) {
          police.impulse.multiplyScalar(-0.25);
          police.group.rotation.y += Math.PI * 0.18;
          if (police.collisionCooldown <= 0) {
            this.vehicleSystem?.damageVehicle(police, Math.max(2, speed * 0.5), police.group.position, 'police');
            police.collisionCooldown = 1;
          }
        }
        for (const wheel of police.wheels) wheel.rotation.x += speed * dt / 0.36;
      }
      police.phase += dt * 9;
      const night = this.world?.nightFactor ?? 0;
      const flashOn = Math.sin(police.phase) > 0;
      police.group.children[2].material.color.copy(BEACON_BLUE_BASE).lerp(flashOn ? BEACON_BLUE_ON : BEACON_BLUE_OFF, 0.45 + night * 0.55);
      police.group.children[3].material.color.copy(BEACON_RED_BASE).lerp(flashOn ? BEACON_RED_OFF : BEACON_RED_ON, 0.45 + night * 0.55);
      if (distance < 7 && !police.officerSpawned) {
        police.officerSpawned = true;
        const officer = this.createPedestrian(police.group.position.x + 2, police.group.position.z, true);
        officer.hostile = true;
        officer.direction.copy(toPlayer).normalize();
      }
      const limit = (this.world?.bounds ?? 185) - 4;
      police.group.position.x = THREE.MathUtils.clamp(police.group.position.x, -limit, limit);
      police.group.position.z = THREE.MathUtils.clamp(police.group.position.z, -limit, limit);
    }
  }
}
