import * as THREE from 'three';
import { sfx } from './audio.js?v=2';
import { createHeadBeam, createBlastLight } from './fx.js';

const carPaints = [0x273b58, 0x7d2f3d, 0x68777c, 0xb88b43, 0x252c37, 0x315e67];
const geometryCache = new Map();
const sharedGeometry = (Geometry, ...args) => {
  const key = `${Geometry.name}:${args.join(',')}`;
  if (!geometryCache.has(key)) geometryCache.set(key, new Geometry(...args));
  return geometryCache.get(key);
};
const particleGeometry = new THREE.SphereGeometry(1, 6, 5);

const TRAFFIC_EXTRA_CARS = 52;     // on top of the 12 hand-placed cars

export class VehicleSystem {
  constructor(scene, world, hooks = {}) {
    this.scene = scene;
    this.world = world;
    this.hooks = hooks;
    this.cars = [];
    this.activeVehicle = null;
    this.npcs = null;
    this.nightFactor = 0;
    this.lightOverride = null;
    this.audioContext = null;
    this.engineOsc = null;
    this.engineGain = null;
    this.particles = [];
    this.smokeClock = 0;
    this.simulationRadius = 140;
    this.drawRadius = 190;
    this.activeVehicleCap = 24;
    this.maxParticles = 180;
    this.simulationRefresh = 0;
    this.simulatedVehicles = new Set();
  }

  setQuality(preset) {
    this.simulationRadius = preset.simulationRadius;
    this.drawRadius = preset.drawRadius;
    this.activeVehicleCap = preset.vehicleCap;
    this.maxParticles = preset.particleCap;
    this.simulationRefresh = 0;
    while (this.particles.length > this.maxParticles) {
      const particle = this.particles.shift();
      this.scene.remove(particle.mesh);
      if (particle.type === 'explosion') particle.mesh.geometry.dispose();
      particle.mesh.material.dispose();
      if (particle.ring) {
        this.scene.remove(particle.ring);
        particle.ring.geometry.dispose();
        particle.ring.material.dispose();
      }
      if (particle.light) this.scene.remove(particle.light);
    }
  }

  refreshSimulationSet(playerPosition) {
    const candidates = [
      ...this.cars,
      ...(this.npcs?.police ?? [])
    ].filter((vehicle) => !vehicle.disabled && !vehicle.destroyed && !vehicle.isDestroyed)
      .map((vehicle) => ({ vehicle, distanceSq: vehicle.group.position.distanceToSquared(playerPosition) }))
      .filter(({ distanceSq }) => distanceSq <= this.simulationRadius * this.simulationRadius)
      .sort((a, b) => a.distanceSq - b.distanceSq);
    this.simulatedVehicles.clear();
    for (const { vehicle } of candidates.slice(0, this.activeVehicleCap)) this.simulatedVehicles.add(vehicle);
    if (this.activeVehicle && !this.activeVehicle.destroyed) this.simulatedVehicles.add(this.activeVehicle);
    const drawRadiusSq = this.drawRadius * this.drawRadius;
    for (const vehicle of [...this.cars, ...(this.npcs?.police ?? [])]) {
      vehicle.group.visible = !vehicle.disabled &&
        vehicle.group.position.distanceToSquared(playerPosition) <= drawRadiusSq;
    }
  }

  isSimulated(vehicle) {
    return this.simulatedVehicles.has(vehicle);
  }

  setNPCSystem(npcs) {
    this.npcs = npcs;
    npcs.vehicleSystem = this;
  }

  createCar(position, color, options = {}) {
    const group = new THREE.Group();
    group.position.copy(position);
    const paint = new THREE.MeshStandardMaterial({ color, metalness: 0.62, roughness: 0.27 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x99d3e2, metalness: 0.3, roughness: 0.18, transparent: true, opacity: 0.68, depthWrite: false });
    const dark = new THREE.MeshStandardMaterial({ color: 0x131820, roughness: 0.7 });
    const lamp = new THREE.MeshStandardMaterial({ color: 0xfff0c1, emissive: 0xffc15e, emissiveIntensity: 2 });
    const tailLamp = new THREE.MeshStandardMaterial({ color: 0xe94a45, emissive: 0xb41218, emissiveIntensity: 1.8 });
    const add = (geometry, material, x, y, z, castShadow = true) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      if (material.color) mesh.userData.originalColor = material.color.getHex();
      if (material.emissive) mesh.userData.originalEmissive = material.emissive.getHex();
      if (material.emissiveIntensity !== undefined) mesh.userData.originalEmissiveIntensity = material.emissiveIntensity;
      group.add(mesh);
      return mesh;
    };
    const sporty = options.sporty ?? Math.random() > 0.55;
    const length = sporty ? 4.2 : 4.6;
    const maxHp = sporty ? 360 : 300;
    add(sharedGeometry(THREE.BoxGeometry, 1.9, 0.67, length), paint, 0, 0.72, 0);
    add(sharedGeometry(THREE.BoxGeometry, 1.55, 0.63, sporty ? 1.85 : 2), glass, 0, 1.25, -0.12);
    add(sharedGeometry(THREE.BoxGeometry, 1.72, 0.12, length * 0.9), dark, 0, 0.38, 0);
    for (const x of [-0.66, 0.66]) {
      add(sharedGeometry(THREE.BoxGeometry, 0.38, 0.44, 0.05), lamp, x, 0.8, length / 2 + 0.015, false);
      add(sharedGeometry(THREE.BoxGeometry, 0.38, 0.32, 0.05), tailLamp, x, 0.8, -length / 2 - 0.015, false);
    }
    const wheels = [];
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x11151a, roughness: 0.86 });
    for (const x of [-0.98, 0.98]) {
      for (const z of [-1.35, 1.35]) {
        const wheel = add(sharedGeometry(THREE.CylinderGeometry, 0.37, 0.37, 0.24, 12), wheelMat, x, 0.4, z, false);
        wheel.rotation.z = Math.PI / 2;
        wheels.push(wheel);
      }
    }
    const leftHeadlight = createHeadBeam(-0.55, length / 2);
    const rightHeadlight = createHeadBeam(0.55, length / 2);
    group.add(leftHeadlight, rightHeadlight);
    this.scene.add(group);
    const vehicle = {
      group,
      wheels,
      speed: 0,
      velocity: new THREE.Vector3(),
      impulse: new THREE.Vector3(),
      verticalVelocity: 0,
      length,
      headlights: [leftHeadlight, rightHeadlight],
      ai: Boolean(options.ai),
      aiDirection: options.direction ?? 1,
      aiClock: Math.random() * 8,
      lane: null,
      laneSlot: Math.random() < 0.5 ? 0 : 1,
      hitCooldown: 0,
      collisionCooldown: 0,
      playerHitCooldown: 0,
      hp: maxHp,
      maxHp,
      smokeLevel: 0,
      destroyed: false,
      isDestroyed: false,
      respawnTimer: 0,
      spawnPosition: position.clone(),
      spawnRotation: options.rotation ?? 0,
      dimensions: { width: 1.9, length },
      lightMaterials: [lamp, tailLamp],
      lastImpact: 0
    };
    this.cars.push(vehicle);
    return vehicle;
  }

  spawnCityCars() {
    const placements = [
      [3, 0, 10.5, 0], [40, 0, -8, 0], [-40, 0, 9, Math.PI],
      [80, 0, 16, 0], [-80, 0, -13, Math.PI], [120, 0, 4, Math.PI / 2],
      [-120, 0, 15, 0], [8, 0, 40, Math.PI / 2], [-12, 0, -40, -Math.PI / 2],
      [42, 0, 80, Math.PI], [-38, 0, -80, 0], [80, 0, 120, Math.PI]
    ];
    placements.forEach(([x, y, z, rotation], index) => {
      const car = this.createCar(new THREE.Vector3(x, y, z), carPaints[index % carPaints.length], { ai: index > 4, direction: index % 2 ? 1 : -1 });
      car.group.rotation.y = rotation;
      car.spawnRotation = rotation;
      if (car.ai) this.assignLane(car);
    });
    this.spawnExtraTraffic(placements, TRAFFIC_EXTRA_CARS);
  }

  // More AI cars spread over the whole road network, in both directions and lanes. They are never put inside a junction,
  // near the start point, or on top of another car. Only the ones near the player are simulated (see refreshSimulationSet).
  spawnExtraTraffic(placements, count) {
    let seed = 90210;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const taken = placements.map(([x, , z]) => ({ x, z }));
    const halfRoad = (v) => (v === 0 ? 11 : 6);
    let added = 0;
    for (let attempt = 0; attempt < 4000 && added < count; attempt++) {
      const alongX = rnd() < 0.5;                                  // driving along an east-west road
      const road = (Math.floor(rnd() * 11) - 5) * 40;
      const heading = rnd() < 0.5 ? -1 : 1;
      const along = (rnd() * 2 - 1) * 188;
      const cross = Math.round(along / 40) * 40;
      if (Math.abs(along - cross) < halfRoad(cross) + 11) continue;           // keep clear of junctions and crosswalks
      const half = halfRoad(road);
      const slot = rnd() < 0.5 ? 0 : 1;
      const offset = half > 8 ? (slot ? 8.2 : 3.8) : 3;
      // right-hand traffic: heading +z -> -x side, -z -> +x, +x -> +z side, -x -> -z side
      const sign = alongX ? heading : -heading;
      const lane = road + sign * offset;
      const x = alongX ? along : lane;
      const z = alongX ? lane : along;
      if (Math.hypot(x, z) < 22) continue;                                      // not on top of the player's start
      if (taken.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 15 * 15)) continue;
      taken.push({ x, z });
      const index = 12 + added;
      const car = this.createCar(new THREE.Vector3(x, 0, z), carPaints[index % carPaints.length], { ai: true, direction: heading });
      car.laneSlot = slot;
      const yaw = alongX ? (heading > 0 ? Math.PI / 2 : -Math.PI / 2) : (heading > 0 ? 0 : Math.PI);
      car.group.rotation.y = yaw;
      car.spawnRotation = yaw;
      this.assignLane(car);
      added++;
    }
  }

  // Snap an AI car to the right-hand lane of the road it is driving along, facing along that road.
  assignLane(car) {
    const world = this.world;
    const yaw = car.group.rotation.y;
    const fx = Math.round(Math.sin(yaw));
    const fz = fx === 0 ? Math.round(Math.cos(yaw)) : 0;
    const pos = car.group.position;
    const alongX = fx !== 0;
    const crossValue = alongX ? pos.z : pos.x;
    const road = Math.max(-200, Math.min(200, Math.round(crossValue / 40) * 40));
    const half = world?.halfRoad ? world.halfRoad(road) : (road === 0 ? 11 : 6);
    const offset = half > 8 ? (car.laneSlot ? 8.2 : 3.8) : 3;
    // right-hand traffic: heading +z -> -x side, -z -> +x, +x -> +z side, -x -> -z side
    const sign = alongX ? fx : -fz;
    car.lane = { alongX, heading: alongX ? fx : fz, coord: road + sign * offset };
    car.group.rotation.y = Math.atan2(alongX ? fx : 0, alongX ? 0 : fz);
  }

  updateTraffic(car, dt) {
    const lane = car.lane;
    const pos = car.group.position;
    const heading = lane.heading;
    const fx = lane.alongX ? heading : 0;
    const fz = lane.alongX ? 0 : heading;
    // keep a gap to whatever is in front (other cars and the player's car)
    let target = 5.6;
    for (const other of this.cars) {
      if (other === car || other.destroyed || other.isDestroyed) continue;
      const ox = other.group.position.x - pos.x;
      const oz = other.group.position.z - pos.z;
      const ahead = ox * fx + oz * fz;
      if (ahead < 0.5 || ahead > 11) continue;
      const side = Math.abs(ox * fz - oz * fx);
      if (side > 1.9) continue;
      target = Math.min(target, Math.max(0, (ahead - 5.5) * 0.9));
    }
    car.speed += (target - car.speed) * Math.min(1, dt * (target < car.speed ? 3.2 : 1.4));
    const wanted = Math.atan2(fx, fz);
    const diff = Math.atan2(Math.sin(wanted - car.group.rotation.y), Math.cos(wanted - car.group.rotation.y));
    car.group.rotation.y += diff * Math.min(1, dt * 3);
    pos.x += fx * car.speed * dt;
    pos.z += fz * car.speed * dt;
    // drift back into the lane (after a bump) without snapping
    if (lane.alongX) pos.z += (lane.coord - pos.z) * Math.min(1, dt * 1.6);
    else pos.x += (lane.coord - pos.x) * Math.min(1, dt * 1.6);
    car.velocity.x += fx * car.speed;
    car.velocity.z += fz * car.speed;
    for (const wheel of car.wheels) wheel.rotation.x += car.speed * dt / 0.37;
    // end of the road: turn around into the opposite lane instead of teleporting across the map
    const reach = (this.world?.roadReach ?? 206) - 4;
    const along = lane.alongX ? pos.x : pos.z;
    if ((heading > 0 && along > reach) || (heading < 0 && along < -reach)) {
      car.group.rotation.y += Math.PI;
      this.assignLane(car);
    }
  }

  nearest(position, maxDistance) {
    if (this.activeVehicle) return null;
    let best = null;
    let distance = maxDistance;
    for (const car of this.cars) {
      if (!this.isSimulated(car)) continue;
      if (car.destroyed || car.isDestroyed) continue;
      const current = position.distanceTo(car.group.position);
      if (current < distance) {
        best = car;
        distance = current;
      }
    }
    return best;
  }

  nearestDurableVehicle(position, maxDistance) {
    let best = null;
    let distance = maxDistance;
    const vehicles = [
      ...this.cars.filter((car) => this.isSimulated(car) && !car.destroyed && !car.isDestroyed),
      ...(this.npcs?.police.filter((car) => this.isSimulated(car) && !car.disabled && !car.destroyed) ?? [])
    ];
    for (const vehicle of vehicles) {
      const current = position.distanceTo(vehicle.group.position);
      if (current < distance) {
        best = vehicle;
        distance = current;
      }
    }
    return best;
  }

  enter(vehicle, player, npcs) {
    if (!vehicle || this.activeVehicle) return false;
    this.activeVehicle = vehicle;
    this.player = player;
    this.npcs = npcs;
    this.entering = true;
    this.entryTimer = 0.62;
    this.entryStart = vehicle.group.position.clone().add(
      new THREE.Vector3(-2.2, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), vehicle.group.rotation.y)
    );
    this.entryTarget = vehicle.group.position.clone().add(
      new THREE.Vector3(-1.35, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), vehicle.group.rotation.y)
    );
    player.isDriving = true;
    player.avatar.visible = true;
    player.group.rotation.y = vehicle.group.rotation.y;
    player.position.copy(this.entryStart);
    player.setAvatarSeated(false);
    this.npcs.ejectDriver(vehicle.group.position, new THREE.Vector3(Math.sin(vehicle.group.rotation.y), 0, Math.cos(vehicle.group.rotation.y)));
    this.npcs.panicAt(vehicle.group.position, 4, 5);
    sfx.hijack();
    return true;
  }

  exit(player) {
    const vehicle = this.activeVehicle;
    if (!vehicle) return;
    const side = new THREE.Vector3(1.7, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), vehicle.group.rotation.y);
    player.position.copy(vehicle.group.position).add(side);
    player.position.y = 0;
    player.isDriving = false;
    player.setAvatarSeated(false);
    this.entering = false;
    this.activeVehicle = null;
    sfx.carDoor(false);
  }

  reset(player = this.player) {
    if (this.activeVehicle && player) this.exit(player);
    this.activeVehicle = null;
    this.entering = false;
    this.entryTimer = 0;
    for (const car of this.cars) {
      this.respawn(car);
      car.hitCooldown = 0;
      car.collisionCooldown = 0;
      car.playerHitCooldown = 0;
      car.aiClock = 0;
    }
    for (const particle of this.particles) {
      this.scene.remove(particle.mesh);
      if (particle.type === 'explosion') particle.mesh.geometry.dispose();
      particle.mesh.material.dispose();
      if (particle.ring) {
        this.scene.remove(particle.ring);
        particle.ring.geometry.dispose();
        particle.ring.material.dispose();
      }
      if (particle.light) this.scene.remove(particle.light);
    }
    this.particles.length = 0;
    this.smokeClock = 0;
    this.lightOverride = null;
    this.nightFactor = 0;
    this.updateLights();
    if (this.engineGain && this.audioContext) {
      this.engineGain.gain.setTargetAtTime(0, this.audioContext.currentTime, 0.04);
    }
  }

  updateAirborne(vehicle, dt) {
    if (vehicle.group.position.y > 0 || vehicle.verticalVelocity > 0) {
      vehicle.verticalVelocity -= 18 * dt;
      vehicle.group.position.y += vehicle.verticalVelocity * dt;
      if (vehicle.group.position.y <= 0) {
        vehicle.group.position.y = 0;
        vehicle.verticalVelocity = vehicle.verticalVelocity < -1 ? -vehicle.verticalVelocity * 0.18 : 0;
      }
    } else {
      vehicle.group.position.y = 0;
      vehicle.verticalVelocity = 0;
    }
    vehicle.group.rotation.x = THREE.MathUtils.damp(vehicle.group.rotation.x, 0, 3.2, dt);
    vehicle.group.rotation.z = THREE.MathUtils.damp(vehicle.group.rotation.z, 0, 3.2, dt);
  }

  get lightLevel() {
    return this.lightOverride === null ? this.nightFactor : (this.lightOverride ? 1 : 0);
  }

  setNightFactor(value) {
    const next = THREE.MathUtils.clamp(value, 0, 1);
    if (Math.abs(next - this.nightFactor) < 0.025) return;
    this.nightFactor = next;
    this.updateLights();
  }

  updateLights() {
    const level = this.lightLevel;
    for (const car of this.cars) {
      for (const headlight of car.headlights) headlight.intensity = 36 * level;
      for (const material of car.lightMaterials) material.emissiveIntensity = level > 0.2 ? 2.6 * level : 0.2;
    }
    for (const police of this.npcs?.police ?? []) {
      for (const headlight of police.headlights ?? []) headlight.intensity = 40 * level;
    }
  }

  toggleLights() {
    this.lightOverride = !(this.lightOverride ?? this.nightFactor > 0.45);
    this.updateLights();
  }

  activateAudio() {
    const context = sfx.ensure();
    if (!context) return;
    this.audioContext = context;
    if (this.engineOsc) return;
    this.engineOsc = context.createOscillator();
    const filter = context.createBiquadFilter();
    this.engineGain = context.createGain();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 42;
    filter.type = 'lowpass';
    filter.frequency.value = 230;
    this.engineGain.gain.value = 0;
    this.engineOsc.connect(filter).connect(this.engineGain).connect(sfx.output);
    this.engineOsc.start();
  }

  applyAreaImpulse(origin, radius, direction, force, damage = force * 0.9, damageFloor = 0, source = 'world') {
    const activeVehicles = [
      ...this.cars.filter((car) => !car.destroyed && !car.isDestroyed),
      ...(this.npcs?.police.filter((car) => !car.disabled && !car.destroyed) ?? [])
    ];
    for (const car of activeVehicles) {
      const offset = car.group.position.clone().sub(origin);
      const distance = offset.length();
      if (distance > radius) continue;
      const away = distance > 0.1 ? offset.normalize() : direction.clone();
      if (away.lengthSq() < 0.01) away.set(1, 0, 0);
      const falloff = Math.max(0, 1 - distance / radius);
      const strength = force * falloff;
      const impulse = away.multiplyScalar(strength);
      impulse.y = 0;
      car.verticalVelocity = Math.min(20, (car.verticalVelocity ?? 0) + strength * 0.34);
      car.group.rotation.x -= away.z * strength * 0.025;
      car.group.rotation.z += away.x * strength * 0.025;
      this.applyDamageToVehicle(car, damage * Math.max(damageFloor, falloff), impulse, car.group.position, source);
    }
  }

  applyDamageToVehicle(vehicle, amount, impulse = new THREE.Vector3(), point = vehicle?.group.position, source = 'world') {
    if (!vehicle || amount <= 0 || vehicle.destroyed || vehicle.isDestroyed || vehicle.disabled) return false;
    vehicle.impulse.add(impulse);
    this.damageVehicle(vehicle, amount, point, source);
    return true;
  }

  damageVehicle(vehicle, amount, point = vehicle.group.position, source = 'world') {
    if (!vehicle || vehicle.destroyed || vehicle.isDestroyed || amount <= 0) return;
    vehicle.hp = Math.max(0, vehicle.hp - amount);
    vehicle.maxHp = vehicle.maxHp ?? 100;
    vehicle.smokeLevel = 1 - vehicle.hp / vehicle.maxHp;
    vehicle.lastImpact = amount;
    vehicle.lastDamageSource = source;
    if (amount >= 12 && (source === 'player' || source === 'persona')) this.npcs?.raiseWanted(1, source);
    if (vehicle.hp <= 0) this.explode(vehicle, point, source);
  }

  spawnParticle(position, color, size, velocity, life, type = 'smoke') {
    if (this.particles.length >= this.maxParticles) return false;
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: type === 'smoke' ? 0.38 : 0.95,
      depthWrite: false,
      blending: type === 'smoke' ? THREE.NormalBlending : THREE.AdditiveBlending
    });
    const mesh = new THREE.Mesh(particleGeometry, material);
    mesh.scale.setScalar(size);
    mesh.position.copy(position);
    this.scene.add(mesh);
    this.particles.push({ mesh, velocity: velocity.clone(), life, maxLife: life, type });
    return true;
  }

  spawnImpactParticles(position, count, color, speed = 5) {
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= this.maxParticles) break;
      const direction = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 + 0.15, Math.random() - 0.5).normalize();
      this.spawnParticle(position, color, 0.045 + Math.random() * 0.045, direction.multiplyScalar(speed * (0.45 + Math.random() * 0.8)), 0.45 + Math.random() * 0.7, 'spark');
    }
  }

  spawnExplosionEffect(origin, strength = 1) {
    const fireball = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffc15c, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending })
    );
    fireball.position.copy(origin);
    this.scene.add(fireball);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.12, 8, 48),
      new THREE.MeshBasicMaterial({ color: 0xff7d32, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending })
    );
    ring.position.set(origin.x, 0.15, origin.z);
    ring.rotation.x = Math.PI / 2;
    this.scene.add(ring);
    const light = createBlastLight();
    light.intensity = 24 * strength;
    light.position.copy(origin);
    this.scene.add(light);
    this.particles.push({
      mesh: fireball,
      ring,
      light,
      velocity: new THREE.Vector3(),
      life: 0.7,
      maxLife: 0.7,
      strength,
      type: 'explosion'
    });
    this.spawnImpactParticles(origin, Math.round(28 * strength), 0xffa23c, 12 * strength);
    sfx.explosion(strength);
    this.hooks.shake?.();
  }

  detonateProp(origin, source = 'world') {
    const center = origin.clone();
    center.y = 1.1;
    this.spawnExplosionEffect(center, 0.72);
    this.npcs?.applyDamageToArea(center, 8, 90, 22, { source });
    this.npcs?.panicAt(center, 11, 16, 0, null, source);
    this.applyAreaImpulse(center, 8, new THREE.Vector3(1, 0, 0), 20, 100, 0.3, source);
    if (this.player && !this.player.isDead) {
      const distance = this.player.position.distanceTo(center);
      if (distance < 7) {
        if (this.activeVehicle) this.damageVehicle(this.activeVehicle, 35 * (1 - distance / 7), center, source);
        else {
          const force = center.clone().sub(this.player.position).setY(0).normalize().multiplyScalar(-10);
          force.y = 4;
          this.player.damage(22 * (1 - distance / 7), force);
        }
      }
    }
  }

  explode(vehicle, impactPoint, source = vehicle.lastDamageSource ?? 'world') {
    if (vehicle.destroyed || vehicle.isDestroyed) return;
    vehicle.destroyed = true;
    vehicle.isDestroyed = true;
    vehicle.respawnTimer = vehicle.police ? 24 : 18;
    vehicle.speed = 0;
    vehicle.velocity.set(0, 0, 0);
    for (const light of vehicle.headlights ?? []) light.intensity = 0;
    vehicle.group.traverse((object) => {
      if (object.isMesh && object.material?.color) {
        object.material.color.multiplyScalar(0.24);
        object.material.emissive?.set(0x36140d);
        object.material.emissiveIntensity = 0.7;
      }
    });
    const origin = vehicle.group.position.clone();
    origin.y = 1.1;
    this.spawnExplosionEffect(origin, 1);
    this.hooks.message?.('VEHICLE CRITICAL — EVACUATE');
    this.world?.damageProps(origin, 12, 210, 34, source);
    this.npcs?.panicAt(origin, 12, 20, 70, null, source);
    const nearbyVehicles = [
      ...this.cars.filter((other) => !other.destroyed && !other.isDestroyed),
      ...(this.npcs?.police.filter((other) => !other.disabled && !other.destroyed) ?? [])
    ];
    for (const other of nearbyVehicles) {
      if (other === vehicle) continue;
      const distance = other.group.position.distanceTo(origin);
      if (distance > 12) continue;
      const direction = other.group.position.clone().sub(origin).setY(0).normalize();
      direction.multiplyScalar(22 * (1 - distance / 12));
      direction.y = 4;
      this.applyDamageToVehicle(other, 25 * (1 - distance / 12), direction, origin, source);
    }
    if (this.activeVehicle === vehicle && this.player) {
      const exitDirection = new THREE.Vector3(Math.sin(vehicle.group.rotation.y + Math.PI / 2), 0, Math.cos(vehicle.group.rotation.y + Math.PI / 2));
      this.exit(this.player);
      this.player.position.copy(vehicle.group.position).addScaledVector(exitDirection, 3.2);
      this.world?.resolveCircle(this.player.position, 0.3);
      const ejection = exitDirection.multiplyScalar(5);
      ejection.y = 4.2;
      this.player.damage(45, ejection);
    }
  }

  updateParticles(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const particle = this.particles[i];
      particle.life -= dt;
      const age = 1 - Math.max(0, particle.life) / particle.maxLife;
      if (particle.type === 'explosion') {
        particle.mesh.scale.setScalar(particle.strength * (1 + age * 4.8));
        particle.mesh.material.opacity = Math.max(0, 0.95 * (1 - age));
        particle.ring.scale.setScalar(particle.strength * (1 + age * 8));
        particle.ring.material.opacity = Math.max(0, 0.9 * (1 - age));
        particle.light.intensity = Math.max(0, 24 * particle.strength * (1 - age));
      } else {
        particle.velocity.y -= (particle.type === 'smoke' ? -0.65 : 9) * dt;
        particle.mesh.position.addScaledVector(particle.velocity, dt);
        particle.mesh.scale.multiplyScalar(particle.type === 'smoke' ? 1 + dt * 0.9 : 1);
        particle.mesh.material.opacity = Math.max(0, (particle.type === 'smoke' ? 0.38 : 0.95) * (1 - age));
      }
      if (particle.life <= 0) {
        this.scene.remove(particle.mesh);
        if (particle.type === 'explosion') particle.mesh.geometry.dispose();
        particle.mesh.material.dispose();
        if (particle.ring) {
          this.scene.remove(particle.ring);
          particle.ring.geometry.dispose();
          particle.ring.material.dispose();
        }
        if (particle.light) this.scene.remove(particle.light);
        this.particles.splice(i, 1);
      }
    }
  }

  resolveVehicleCollisions() {
    const active = this.cars.filter((car) => this.isSimulated(car) && !car.destroyed && !car.isDestroyed);
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i];
        const b = active[j];
        const dx = b.group.position.x - a.group.position.x;
        const dz = b.group.position.z - a.group.position.z;
        const axes = [
          [Math.cos(a.group.rotation.y), -Math.sin(a.group.rotation.y)],
          [Math.sin(a.group.rotation.y), Math.cos(a.group.rotation.y)],
          [Math.cos(b.group.rotation.y), -Math.sin(b.group.rotation.y)],
          [Math.sin(b.group.rotation.y), Math.cos(b.group.rotation.y)]
        ];
        let minimumOverlap = Infinity;
        let nx = 0;
        let nz = 0;
        let separated = false;
        for (const [axisX, axisZ] of axes) {
          const aRight = [Math.cos(a.group.rotation.y), -Math.sin(a.group.rotation.y)];
          const aForward = [Math.sin(a.group.rotation.y), Math.cos(a.group.rotation.y)];
          const bRight = [Math.cos(b.group.rotation.y), -Math.sin(b.group.rotation.y)];
          const bForward = [Math.sin(b.group.rotation.y), Math.cos(b.group.rotation.y)];
          const radiusA = a.dimensions.width / 2 * Math.abs(axisX * aRight[0] + axisZ * aRight[1]) +
            a.dimensions.length / 2 * Math.abs(axisX * aForward[0] + axisZ * aForward[1]);
          const radiusB = b.dimensions.width / 2 * Math.abs(axisX * bRight[0] + axisZ * bRight[1]) +
            b.dimensions.length / 2 * Math.abs(axisX * bForward[0] + axisZ * bForward[1]);
          const signedDistance = dx * axisX + dz * axisZ;
          const overlap = radiusA + radiusB - Math.abs(signedDistance);
          if (overlap <= 0) { separated = true; break; }
          if (overlap < minimumOverlap) {
            minimumOverlap = overlap;
            const sign = signedDistance < 0 ? -1 : 1;
            nx = axisX * sign;
            nz = axisZ * sign;
          }
        }
        if (separated) continue;
        const overlap = minimumOverlap + 0.01;
        const aWeight = a.ai ? 0.5 : 0.25;
        a.group.position.x -= nx * overlap * aWeight;
        a.group.position.z -= nz * overlap * aWeight;
        b.group.position.x += nx * overlap * (1 - aWeight);
        b.group.position.z += nz * overlap * (1 - aWeight);
        const relative = (a.velocity.x - b.velocity.x) * nx + (a.velocity.z - b.velocity.z) * nz;
        if (relative <= 0.25) continue;
        const impulse = Math.min(12, relative * 0.55);
        a.impulse.x -= nx * impulse;
        a.impulse.z -= nz * impulse;
        b.impulse.x += nx * impulse;
        b.impulse.z += nz * impulse;
        a.speed *= 0.72;
        b.speed *= 0.72;
        a.group.rotation.y -= nz * 0.08;
        b.group.rotation.y += nx * 0.08;
        const damage = Math.max(0, (relative - 2) * 2.4);
        if (relative > 2.5) sfx.crash(relative / 14);
        const collisionSource = a === this.activeVehicle ? 'player' : b === this.activeVehicle ? 'traffic' : 'traffic';
        this.damageVehicle(a, damage, a.group.position, collisionSource);
        this.damageVehicle(b, damage, b.group.position, collisionSource);
        if (damage > 5) this.spawnImpactParticles(a.group.position.clone().lerp(b.group.position, 0.5).add(new THREE.Vector3(0, 0.7, 0)), 4, 0xffbf55, 5);
      }
    }
  }

  update(dt, input, player = this.player) {
    this.lastDelta = dt;
    if (player) this.player = player;
    this.simulationRefresh -= dt;
    if (this.simulationRefresh <= 0 && player) {
      this.simulationRefresh = 0.35;
      this.refreshSimulationSet(player.position);
    }
    this.updateParticles(dt);
    this.smokeClock += dt;
    for (const car of this.cars) {
      if (car.destroyed || car.isDestroyed) {
        car.respawnTimer -= dt;
        if (car.respawnTimer <= 0) this.respawn(car);
        continue;
      }
      if (!this.isSimulated(car)) continue;
      car.hitCooldown = Math.max(0, car.hitCooldown - dt);
      if (car === this.activeVehicle) continue;
      car.aiClock += dt;
      car.impulse.multiplyScalar(Math.max(0, 1 - dt * 1.8));
      car.group.position.addScaledVector(car.impulse, dt);
      this.updateAirborne(car, dt);
      car.velocity.copy(car.impulse);
      if (car.ai) {
        if (!car.lane) this.assignLane(car);
        this.updateTraffic(car, dt);
      }
      const impact = car.velocity.length();
      if (this.world?.resolveVehicle(car.group.position, 1.05, car.length / 2, car.group.rotation.y, car.velocity)) {
        car.impulse.multiplyScalar(-0.25);
        if (car.ai) {
          car.group.rotation.y += Math.PI;
          car.speed = 0;
          this.assignLane(car);
        }
        if (impact > 2.5) {
          this.damageVehicle(car, impact * 2.5, car.group.position, car === this.activeVehicle ? 'player' : 'traffic');
          sfx.crash(impact / 18);
        }
      }
      if (car.hp < 50 && this.smokeClock > 0.18) {
        this.spawnParticle(car.group.localToWorld(new THREE.Vector3(0, 1.05, car.length * 0.27)), 0x34383b, 0.1 + (100 - car.hp) / 400, new THREE.Vector3((Math.random() - 0.5) * 0.35, 0.7, (Math.random() - 0.5) * 0.35), 0.8, 'smoke');
      }
      if (car.hp < 25 && Math.random() < dt * 7) {
        this.spawnImpactParticles(car.group.localToWorld(new THREE.Vector3((Math.random() - 0.5) * 0.7, 0.8, car.length * 0.25)), 1, 0xff7b27, 4);
      }
    }
    if (this.smokeClock > 0.18) this.smokeClock = 0;
    this.resolveVehicleCollisions();
    this.resolvePoliceCollisions();
    this.checkPedestrianImpacts();
    const car = this.activeVehicle;
    if (!car) {
      if (this.engineGain && this.audioContext) this.engineGain.gain.setTargetAtTime(0, this.audioContext.currentTime, 0.08);
      this.resolvePedestrianCollisions();
      return;
    }
    if (this.entering) {
      this.entryTimer = Math.max(0, this.entryTimer - dt);
      this.player.position.lerp(this.entryTarget, 1 - Math.exp(-10 * dt));
      if (this.entryTimer === 0) {
        this.entering = false;
        this.player.position.copy(car.group.position);
        this.player.position.y = 0.12;
      }
      if (this.engineGain && this.audioContext) this.engineGain.gain.setTargetAtTime(0, this.audioContext.currentTime, 0.08);
      return;
    }
    if (car.destroyed) return;
    const throttle = (input.w || input.arrowup ? 1 : 0) - (input.s || input.arrowdown ? 1 : 0);
    const steerLeft = Boolean(input.a || input.arrowleft);
    const steerRight = Boolean(input.d || input.arrowright);
    const steering = Number(steerLeft) - Number(steerRight);
    const handbrake = Boolean(input[' ']);
    car.speed += throttle * 15 * dt;
    car.speed *= Math.exp(-(handbrake ? 2.5 : 0.62) * dt);
    car.speed = THREE.MathUtils.clamp(car.speed, -9, 30);
    const steeringScale = THREE.MathUtils.clamp(Math.abs(car.speed) / 5, 0, 1);
    // steering > 0 = A / left. The car faces +Z at yaw 0 and +X is the driver's LEFT there, so left means a larger yaw.
    car.group.rotation.y += steering * steeringScale * Math.sign(car.speed || 1) * 1.55 * dt;
    car.steer = (car.steer ?? 0) + (steering - (car.steer ?? 0)) * Math.min(1, dt * 8);     // read by the driving animation
    const forward = new THREE.Vector3(Math.sin(car.group.rotation.y), 0, Math.cos(car.group.rotation.y));
    car.velocity.copy(forward).multiplyScalar(car.speed);
    car.group.position.addScaledVector(car.velocity, dt);
    this.updateAirborne(car, dt);
    const collided = this.world?.resolveVehicle(car.group.position, 1.05, car.length / 2, car.group.rotation.y, car.velocity);
    if (collided && Math.abs(car.speed) > 2) {
      const impact = Math.abs(car.speed);
      this.damageVehicle(car, impact * 2.1, car.group.position, 'player');
      sfx.crash(impact / 18);
      car.speed *= -0.18;
      this.hooks.shake?.();
      this.npcs?.panicAt(car.group.position, 6, impact * 0.7, impact * 3, null, 'player');
    }
    if (car.destroyed) return;
    const roadLimit = (this.world?.bounds ?? 185) - 7;
    car.group.position.x = THREE.MathUtils.clamp(car.group.position.x, -roadLimit, roadLimit);
    car.group.position.z = THREE.MathUtils.clamp(car.group.position.z, -roadLimit, roadLimit);
    for (const wheel of car.wheels) wheel.rotation.x += car.speed * dt / 0.37;
    for (const headlight of car.headlights) headlight.intensity = 36 * this.lightLevel;
    if (this.engineOsc && this.audioContext) {
      const time = this.audioContext.currentTime;
      this.engineOsc.frequency.setTargetAtTime(38 + Math.abs(car.speed) * 5 + Math.max(0, throttle) * 30, time, 0.06);
      this.engineGain.gain.setTargetAtTime(0.025 + Math.abs(car.speed) * 0.001, time, 0.08);
    }
    this.resolveVehicleCollisions();
    this.resolvePoliceCollisions();
    this.resolvePedestrianCollisions();
    this.checkPedestrianImpacts();
  }

  resolvePedestrianCollisions() {
    if (!this.npcs) return;
    const traffic = [
      ...this.cars.filter((car) => this.isSimulated(car) && !car.destroyed && !car.isDestroyed).map((vehicle) => ({ vehicle, police: false })),
      ...this.npcs.police.filter((vehicle) => this.isSimulated(vehicle) && !vehicle.disabled && !vehicle.destroyed).map((vehicle) => ({ vehicle, police: true }))
    ];
    for (const entry of traffic) {
      const car = entry.vehicle;
      const yaw = car.group.rotation.y;
      const reachSq = (car.length / 2 + 1.2) * (car.length / 2 + 1.2);
      for (const ped of this.npcs.pedestrians) {
        if (ped.health <= 0 || !ped.simActive) continue;
        const ex = ped.position.x - car.group.position.x;
        const ez = ped.position.z - car.group.position.z;
        if (ex * ex + ez * ez > reachSq) continue;
        const local = ped.position.clone().sub(car.group.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
        const closestX = THREE.MathUtils.clamp(local.x, -car.dimensions.width / 2, car.dimensions.width / 2);
        const closestZ = THREE.MathUtils.clamp(local.z, -car.length / 2, car.length / 2);
        let dx = local.x - closestX;
        let dz = local.z - closestZ;
        const distanceSq = dx * dx + dz * dz;
        const radius = 0.3;
        if (distanceSq >= radius * radius) continue;
        let depth;
        if (distanceSq < 1e-8) {
          const xExit = Math.min(Math.abs(local.x + car.dimensions.width / 2), Math.abs(car.dimensions.width / 2 - local.x));
          const zExit = Math.min(Math.abs(local.z + car.length / 2), Math.abs(car.length / 2 - local.z));
          if (xExit < zExit) {
            dx = local.x < 0 ? -1 : 1;
            dz = 0;
            depth = xExit + radius;
          } else {
            dx = 0;
            dz = local.z < 0 ? -1 : 1;
            depth = zExit + radius;
          }
        } else {
          const distance = Math.sqrt(distanceSq);
          dx /= distance;
          dz /= distance;
          depth = radius - distance;
        }
        local.x += dx * depth;
        local.z += dz * depth;
        const corrected = local.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(car.group.position);
        ped.position.x = corrected.x;
        ped.position.z = corrected.z;
        const impactSpeed = entry.police ? car.velocity.length() : Math.max(Math.abs(car.speed), car.velocity.length());
        const cooldown = entry.police ? car.collisionCooldown : car.hitCooldown;
        if (impactSpeed > 3 && cooldown <= 0) {
          sfx.crash(impactSpeed / 18);
          const source = entry.police ? 'police' : car === this.activeVehicle ? 'player' : 'traffic';
          this.npcs.panicAt(ped.position, 4.5, Math.max(12, impactSpeed), Math.max(35, impactSpeed * 8), null, source);
          if (entry.police) {
            this.damageVehicle(car, Math.max(2, impactSpeed * 0.45), car.group.position, 'police');
            car.collisionCooldown = 1.4;
          } else {
            this.damageVehicle(car, Math.max(2, impactSpeed * 0.45), car.group.position, source);
            car.hitCooldown = 1.4;
          }
        }
      }
    }
  }

  resolvePlayerCollision(player) {
    if (player.isDriving) return;
    const traffic = [
      ...this.cars.filter((car) => !car.destroyed && !car.isDestroyed),
      ...(this.npcs?.police.filter((car) => !car.disabled && !car.destroyed) ?? [])
    ];
    for (const car of traffic) {
      car.playerHitCooldown = Math.max(0, (car.playerHitCooldown ?? 0) - this.lastDelta);
      const local = player.position.clone().sub(car.group.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), -car.group.rotation.y);
      const halfWidth = car.dimensions.width / 2;
      const halfLength = car.length / 2;
      const closestX = THREE.MathUtils.clamp(local.x, -halfWidth, halfWidth);
      const closestZ = THREE.MathUtils.clamp(local.z, -halfLength, halfLength);
      let dx = local.x - closestX;
      let dz = local.z - closestZ;
      const distanceSq = dx * dx + dz * dz;
      const radius = 0.34;
      if (distanceSq >= radius * radius) continue;
      let penetration;
      if (distanceSq < 1e-8) {
        const xExit = Math.min(Math.abs(local.x + halfWidth), Math.abs(halfWidth - local.x));
        const zExit = Math.min(Math.abs(local.z + halfLength), Math.abs(halfLength - local.z));
        if (xExit < zExit) {
          dx = local.x < 0 ? -1 : 1;
          dz = 0;
          penetration = xExit + radius;
        } else {
          dx = 0;
          dz = local.z < 0 ? -1 : 1;
          penetration = zExit + radius;
        }
      } else {
        const distance = Math.sqrt(distanceSq);
        dx /= distance;
        dz /= distance;
        penetration = radius - distance;
      }
      local.x += dx * penetration;
      local.z += dz * penetration;
      const normal = new THREE.Vector3(dx, 0, dz).applyAxisAngle(new THREE.Vector3(0, 1, 0), car.group.rotation.y).normalize();
      player.position.copy(local.applyAxisAngle(new THREE.Vector3(0, 1, 0), car.group.rotation.y).add(car.group.position));
      const vehicleSpeed = Math.max(Math.abs(car.speed ?? 0), car.velocity.length());
      const playerVelocity = player.velocity.clone().add(player.knockbackVelocity ?? new THREE.Vector3());
      const relativeImpact = playerVelocity.sub(car.velocity).dot(normal);
      if (vehicleSpeed < 2.5 || relativeImpact <= 2.5 || car.playerHitCooldown > 0) continue;
      const impact = Math.min(20, relativeImpact);
      const knockback = normal.multiplyScalar(3.2 + impact * 0.55);
      knockback.y = 1.8 + impact * 0.22;
      player.damage(Math.min(42, 4 + impact * 2.4), knockback);
      this.damageVehicle(car, Math.max(1, impact * 0.3), car.group.position, 'traffic');
      sfx.crash(impact / 14);
      car.playerHitCooldown = 0.4;
      this.hooks.shake?.();
    }
  }

  checkPedestrianImpacts() {
    if (!this.npcs) return;
    for (const car of this.cars) {
      const impactSpeed = Math.max(Math.abs(car.speed), car.velocity.length());
      if (car.destroyed || impactSpeed < 3 || car.hitCooldown > 0) continue;
      const hit = this.npcs.pedestrians.find((ped) => {
        if (ped.health <= 0 || !ped.simActive) return false;
        const local = ped.position.clone().sub(car.group.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), -car.group.rotation.y);
        return Math.abs(local.x) < 1.18 && Math.abs(local.z) < car.length / 2 + 0.35;
      });
      if (!hit) continue;
      const source = car === this.activeVehicle ? 'player' : 'traffic';
      this.npcs.panicAt(car.group.position, 5, Math.max(12, impactSpeed), Math.max(35, impactSpeed * 8), null, source);
      sfx.crash(impactSpeed / 18);
      this.damageVehicle(car, Math.max(2, impactSpeed * 0.45), car.group.position, source);
      car.hitCooldown = 1.4;
    }
  }

  resolvePoliceCollisions() {
    if (!this.npcs) return;
    for (const police of this.npcs.police) {
      if (!this.isSimulated(police)) continue;
      if (police.disabled || police.destroyed) continue;
      const group = police.group;
      for (const car of this.cars) {
        if (car.destroyed) continue;
        const dx = car.group.position.x - group.position.x;
        const dz = car.group.position.z - group.position.z;
        const distance = Math.hypot(dx, dz);
        if (distance >= 2.35) continue;
        const nx = distance < 1e-4 ? 1 : dx / distance;
        const nz = distance < 1e-4 ? 0 : dz / distance;
        const overlap = 2.35 - distance + 0.02;
        car.group.position.x += nx * overlap * 0.55;
        car.group.position.z += nz * overlap * 0.55;
        group.position.x -= nx * overlap * 0.45;
        group.position.z -= nz * overlap * 0.45;
        if (police.collisionCooldown > 0) continue;
        const relative = (police.velocity.x - car.velocity.x) * nx + (police.velocity.z - car.velocity.z) * nz;
        if (relative <= 2) continue;
        const damage = Math.min(42, (relative - 1.5) * 2.2);
        sfx.crash(relative / 18);
        this.damageVehicle(car, damage, car.group.position, 'police');
        this.damageVehicle(police, damage * 0.7, group.position, 'police');
        car.impulse.x += nx * relative * 0.35;
        car.impulse.z += nz * relative * 0.35;
        police.velocity.x -= nx * relative * 0.25;
        police.velocity.z -= nz * relative * 0.25;
        police.collisionCooldown = 0.6;
        if (police.destroyed) {
          break;
        }
      }
    }
    const activePolice = this.npcs.police.filter((police) => this.isSimulated(police) && !police.disabled && !police.destroyed);
    for (let i = 0; i < activePolice.length; i++) {
      for (let j = i + 1; j < activePolice.length; j++) {
        const a = activePolice[i];
        const b = activePolice[j];
        const dx = b.group.position.x - a.group.position.x;
        const dz = b.group.position.z - a.group.position.z;
        const distance = Math.hypot(dx, dz);
        if (distance >= 2.35) continue;
        const nx = distance < 1e-4 ? 1 : dx / distance;
        const nz = distance < 1e-4 ? 0 : dz / distance;
        const overlap = 2.35 - distance + 0.02;
        a.group.position.x -= nx * overlap * 0.5;
        a.group.position.z -= nz * overlap * 0.5;
        b.group.position.x += nx * overlap * 0.5;
        b.group.position.z += nz * overlap * 0.5;
        if (a.collisionCooldown > 0 || b.collisionCooldown > 0) continue;
        const relative = (a.velocity.x - b.velocity.x) * nx + (a.velocity.z - b.velocity.z) * nz;
        if (relative <= 2) continue;
        const damage = Math.min(42, (relative - 1.5) * 2.2);
        a.hp = Math.max(0, a.hp - damage);
        b.hp = Math.max(0, b.hp - damage);
        a.collisionCooldown = 0.6;
        b.collisionCooldown = 0.6;
        if (a.hp === 0) this.disablePoliceCar(a);
        if (b.hp === 0) this.disablePoliceCar(b);
      }
    }
  }

  disablePoliceCar(police) {
    if (!police || police.disabled || police.destroyed) return;
    this.explode(police, police.group.position.clone());
  }

  respawn(car) {
    car.destroyed = false;
    car.isDestroyed = false;
    car.hp = car.maxHp;
    car.smokeLevel = 0;
    car.respawnTimer = 0;
    car.group.visible = true;
    car.group.position.copy(car.spawnPosition);
    car.group.position.y = 0;
    car.group.rotation.y = car.spawnRotation;
    if (car.ai) this.assignLane(car);
    car.speed = 0;
    car.impulse.set(0, 0, 0);
    car.velocity.set(0, 0, 0);
    car.verticalVelocity = 0;
    car.group.rotation.x = 0;
    car.group.rotation.z = 0;
    car.group.traverse((object) => {
      if (object.isMesh && object.material?.color) {
        object.material.color.setHex(object.userData.originalColor ?? 0x273b58);
        object.material.emissive?.setHex(object.userData.originalEmissive ?? 0);
        object.material.emissiveIntensity = object.userData.originalEmissiveIntensity ?? 0;
      }
    });
    this.updateLights();
  }
}
