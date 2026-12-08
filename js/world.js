import * as THREE from 'three';
import { createInterior } from './interiors.js';
import { sfx } from './audio.js?v=2';

// ---------------------------------------------------------------------------------------------
// Port Island layout (redesigned)
//
//   * Road centre-lines stay on the 40 m grid (so traffic / NPC / spawn code keeps working).
//   * Every block is now measured from the REAL road edges (main roads are 22 m, others 12 m wide).
//     The old code centred every building on the 40 m pitch and drew sidewalks 4 m from the road
//     centre-line, which put pavement in the middle of the roadway, trees inside buildings and
//     street lights in the middle of the cross street.
//   * Buildings are merged per chunk and use a tiled facade + emissive window texture instead of
//     ~4000 individual window meshes (the old cap meant the whole east half of the city had no lit windows).
//   * No dynamic lights are created for the street: lamps are emissive with additive light pools.
// ---------------------------------------------------------------------------------------------

const GRID = 40;
const ROAD_STEPS = 5;                  // roads at -5..5 * GRID
const halfRoad = (v) => (v === 0 ? 11 : 6);
const ROAD_TOP = 0.055;
const CURB_TOP = 0.12;
const SIDEWALK = 3.4;
const WORLD_BOUNDS = 214;              // edge of the quay (player / cars / NPC are clamped inside)
const ROAD_REACH = 206;                // roads stop at the outer ring road edge
const FACADE_W = 10.8;                 // one facade texture tile = 4 windows wide
const FACADE_H = 12.8;                 // ... and 4 floors high

const box = new THREE.BoxGeometry(1, 1, 1);
const roadMaterial = new THREE.MeshStandardMaterial({ color: 0x2a3644, roughness: 0.94 });
const sidewalkMaterial = new THREE.MeshStandardMaterial({ color: 0x5d6671, roughness: 0.9 });
const plazaMaterial = new THREE.MeshStandardMaterial({ color: 0x4a5560, roughness: 0.92 });
const grassMaterial = new THREE.MeshStandardMaterial({ color: 0x1f3d33, roughness: 1 });
const lineMaterial = new THREE.MeshStandardMaterial({ color: 0xc9ccbd, roughness: 0.8 });
const yellowLineMaterial = new THREE.MeshStandardMaterial({ color: 0xd9b24a, roughness: 0.8 });

function addBox(parent, material, x, y, z, sx, sy, sz, cast = true) {
  const mesh = new THREE.Mesh(box, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addInstances(parent, material, specs, geometry = box, { cast = false, receive = true } = {}) {
  if (!specs.length) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, specs.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < specs.length; i++) {
    const [x, y, z, sx, sy, sz, rotation = 0] = specs[i];
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, rotation, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  mesh.frustumCulled = false;
  parent.add(mesh);
  return mesh;
}

// ---- procedural textures (canvas, generated once) -----------------------------------------------
function canvasTexture(canvas, { srgb = true, repeat = true, anisotropy = 4 } = {}) {
  const texture = new THREE.CanvasTexture(canvas);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = anisotropy;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  return texture;
}

function makeFacadeTextures(seed = 17) {
  const size = 512;
  const cols = 4;
  const rows = 4;
  const cw = size / cols;
  const ch = size / rows;
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const wall = document.createElement('canvas');
  const glow = document.createElement('canvas');
  wall.width = wall.height = glow.width = glow.height = size;
  const w = wall.getContext('2d');
  const g = glow.getContext('2d');
  w.fillStyle = '#d4d8df';
  w.fillRect(0, 0, size, size);
  for (let i = 0; i < 1800; i++) {            // concrete grain
    const v = 196 + Math.floor(rnd() * 40);
    w.fillStyle = `rgba(${v},${v},${v + 4},0.35)`;
    w.fillRect(rnd() * size, rnd() * size, 2, 2);
  }
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  const warm = ['#ffc674', '#ffd79a', '#ffb45e'];
  const cool = ['#a9d6ff', '#c6e6ff'];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cw + cw * 0.17;
      const y = r * ch + ch * 0.2;
      const ww = cw * 0.66;
      const hh = ch * 0.58;
      // slab line between floors
      w.fillStyle = 'rgba(70,78,90,0.35)';
      w.fillRect(c * cw, r * ch + ch - 5, cw, 5);
      // window recess + glass
      w.fillStyle = '#9ba3ae';
      w.fillRect(x - 4, y - 4, ww + 8, hh + 8);
      const grad = w.createLinearGradient(0, y, 0, y + hh);
      grad.addColorStop(0, '#2d3a4a');
      grad.addColorStop(1, '#141b25');
      w.fillStyle = grad;
      w.fillRect(x, y, ww, hh);
      w.fillStyle = 'rgba(150,170,190,0.18)';  // sky reflection
      w.fillRect(x, y, ww * 0.45, hh * 0.35);
      w.fillStyle = '#9ba3ae';                 // mullion
      w.fillRect(x + ww / 2 - 2, y, 4, hh);
      if (rnd() < 0.64) {
        const palette = rnd() < 0.72 ? warm : cool;
        const color = palette[Math.floor(rnd() * palette.length)];
        const half = rnd() < 0.25;
        g.globalAlpha = 0.65 + rnd() * 0.35;
        g.fillStyle = color;
        g.fillRect(x, y, half ? ww / 2 - 2 : ww, hh);
        if (half) { g.globalAlpha = 0.25; g.fillRect(x + ww / 2 + 2, y, ww / 2 - 2, hh); }
        g.globalAlpha = 1;
        g.fillStyle = '#000';                  // mullion stays dark
        g.fillRect(x + ww / 2 - 2, y, 4, hh);
      }
    }
  }
  // plain-wall corner used for roofs (UV pinned to it)
  w.fillStyle = '#c4c9d1';
  w.fillRect(0, size - 10, 10, 10);
  g.fillStyle = '#000';
  g.fillRect(0, size - 10, 10, 10);
  return { map: canvasTexture(wall), emissive: canvasTexture(glow) };
}

function makeSignTexture(text, accent) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const c = canvas.getContext('2d');
  c.fillStyle = '#071018';
  c.fillRect(0, 0, 512, 96);
  c.strokeStyle = accent;
  c.lineWidth = 6;
  c.strokeRect(5, 5, 502, 86);
  c.fillStyle = accent;
  c.font = 'bold 46px "Arial Black", Arial, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.shadowColor = accent;
  c.shadowBlur = 14;
  c.fillText(text, 256, 52);
  return canvasTexture(canvas, { repeat: false, anisotropy: 2 });
}

function makeGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const c = canvas.getContext('2d');
  const gradient = c.createRadialGradient(64, 64, 2, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(255,214,150,0.9)');
  gradient.addColorStop(0.35, 'rgba(255,190,110,0.35)');
  gradient.addColorStop(1, 'rgba(255,170,90,0)');
  c.fillStyle = gradient;
  c.fillRect(0, 0, 128, 128);
  return canvasTexture(canvas, { repeat: false, anisotropy: 1 });
}

// ---- merged building geometry -----------------------------------------------------------------
class GeometryBuilder {
  constructor() {
    this.position = [];
    this.normal = [];
    this.uv = [];
    this.color = [];
    this.index = [];
  }

  // Axis aligned box standing on y0. UVs follow world-scale facade tiling; roof/floor are pinned to plain wall.
  box(x, y0, z, w, h, d, tint, uOffset = 0, vOffset = 0) {
    const hx = w / 2;
    const hz = d / 2;
    const y1 = y0 + h;
    const faces = [
      { n: [0, 0, 1], c: [[-hx, y0, hz], [hx, y0, hz], [hx, y1, hz], [-hx, y1, hz]], span: w },
      { n: [0, 0, -1], c: [[hx, y0, -hz], [-hx, y0, -hz], [-hx, y1, -hz], [hx, y1, -hz]], span: w },
      { n: [1, 0, 0], c: [[hx, y0, hz], [hx, y0, -hz], [hx, y1, -hz], [hx, y1, hz]], span: d },
      { n: [-1, 0, 0], c: [[-hx, y0, -hz], [-hx, y0, hz], [-hx, y1, hz], [-hx, y1, -hz]], span: d }
    ];
    for (const face of faces) {
      const base = this.position.length / 3;
      face.c.forEach(([cx, cy, cz], i) => {
        this.position.push(x + cx, cy, z + cz);
        this.normal.push(...face.n);
        const right = i === 1 || i === 2;
        this.uv.push((right ? face.span : 0) / FACADE_W + uOffset, (i >= 2 ? h : 0) / FACADE_H + vOffset);
        this.color.push(tint.r, tint.g, tint.b);
      });
      this.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    for (const [ny, yy] of [[1, y1], [-1, y0]]) {
      const base = this.position.length / 3;
      const order = ny > 0 ? [[-hx, hz], [hx, hz], [hx, -hz], [-hx, -hz]] : [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
      for (const [cx, cz] of order) {
        this.position.push(x + cx, yy, z + cz);
        this.normal.push(0, ny, 0);
        this.uv.push(0.01, 0.012);
        this.color.push(tint.r * 0.85, tint.g * 0.85, tint.b * 0.85);
      }
      this.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    geometry.setIndex(this.index);
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}

export function createWorld(scene) {
  // ---- lights (static count: no dynamic lights are ever added by the world) --------------------
  const hemisphere = new THREE.HemisphereLight(0x9ebdff, 0x343543, 1.15);
  scene.add(hemisphere);
  const sun = new THREE.DirectionalLight(0xffe6c6, 2.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -62;
  sun.shadow.camera.right = 62;
  sun.shadow.camera.top = 62;
  sun.shadow.camera.bottom = -62;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 320;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  const moonLight = new THREE.DirectionalLight(0x9bb8ff, 0.55);
  moonLight.position.set(45, 80, -55);
  moonLight.castShadow = false;
  scene.add(moonLight);
  const nightAmbient = new THREE.AmbientLight(0x8da7d4, 0);
  scene.add(nightAmbient);

  const timeKeys = [
    { hour: 0, sky: 0x15243e, fog: 0x1b2b45, sun: 0x8fa9e7, sunPower: 0.2, hemi: 1.12, night: 1 },
    { hour: 4.5, sky: 0x263650, fog: 0x34445d, sun: 0x9eafd8, sunPower: 0.26, hemi: 1.08, night: 0.92 },
    { hour: 6, sky: 0x79849b, fog: 0x8b8584, sun: 0xffad7b, sunPower: 0.72, hemi: 0.78, night: 0.48 },
    { hour: 8, sky: 0x8db5cb, fog: 0x9ab8c5, sun: 0xffedcf, sunPower: 2.15, hemi: 1.18, night: 0.05 },
    { hour: 17, sky: 0x7599b4, fog: 0x879eac, sun: 0xffe1b5, sunPower: 1.72, hemi: 0.98, night: 0.08 },
    { hour: 18.5, sky: 0x705568, fog: 0x655663, sun: 0xff956b, sunPower: 0.85, hemi: 0.62, night: 0.5 },
    { hour: 20.25, sky: 0x182844, fog: 0x20344f, sun: 0x9aaddf, sunPower: 0.22, hemi: 1.08, night: 0.96 },
    { hour: 24, sky: 0x15243e, fog: 0x1b2b45, sun: 0x8fa9e7, sunPower: 0.2, hemi: 1.12, night: 1 }
  ].map((key) => ({ ...key, skyC: new THREE.Color(key.sky), fogC: new THREE.Color(key.fog), sunC: new THREE.Color(key.sun) }));
  const moonlightColor = new THREE.Color(0x8da7d4);
  const hemiGround = new THREE.Color(0x65738a);
  const hemiGroundDay = new THREE.Color(0x756b5a);
  const tmpColorA = new THREE.Color();
  const tmpColorB = new THREE.Color();
  const sunDirection = new THREE.Vector3();
  let timeOfDay = 19.75;
  const cycleDuration = 24 * 60; // One real minute per in-game hour.
  let nightFactor = 0.9;
  const nightMaterials = [];             // emissive materials driven by night factor: [material, day, night]
  const poolMaterial = new THREE.MeshBasicMaterial({
    map: makeGlowTexture(), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: true
  });
  let shadowSnap = 1;
  const shadowFocus = new THREE.Vector3();

  const updateLighting = (dt, focus) => {
    timeOfDay = THREE.MathUtils.euclideanModulo(timeOfDay + dt * 24 / cycleDuration, 24);
    let index = 0;
    while (index < timeKeys.length - 1 && timeOfDay >= timeKeys[index + 1].hour) index++;
    const from = timeKeys[index];
    const to = timeKeys[Math.min(index + 1, timeKeys.length - 1)];
    const blend = THREE.MathUtils.smoothstep(timeOfDay, from.hour, to.hour);
    scene.background.copy(from.skyC).lerp(to.skyC, blend);
    scene.fog.color.copy(from.fogC).lerp(to.fogC, blend);
    sun.color.copy(from.sunC).lerp(to.sunC, blend);
    sun.intensity = THREE.MathUtils.lerp(from.sunPower, to.sunPower, blend);
    hemisphere.intensity = THREE.MathUtils.lerp(from.hemi, to.hemi, blend);
    nightFactor = THREE.MathUtils.lerp(from.night, to.night, blend);
    hemisphere.color.copy(from.skyC).lerp(to.skyC, blend).lerp(moonlightColor, nightFactor * 0.55);
    hemisphere.groundColor.copy(hemiGround).lerp(hemiGroundDay, (1 - nightFactor) * 0.55);
    scene.fog.density = THREE.MathUtils.lerp(0.0038, 0.0019, nightFactor);
    const angle = timeOfDay / 24 * Math.PI * 2 - Math.PI / 2;
    // shadow-casting light never points up from below the ground; it only follows the sun while above the horizon
    sunDirection.set(Math.cos(angle) * 90, Math.max(Math.sin(angle) * 135, 34), 52).normalize();
    if (focus) shadowFocus.set(Math.round(focus.x / shadowSnap) * shadowSnap, 0, Math.round(focus.z / shadowSnap) * shadowSnap);
    sun.target.position.copy(shadowFocus);
    sun.position.copy(shadowFocus).addScaledVector(sunDirection, 150);
    moonLight.position.set(-Math.cos(angle) * 95, 90, -Math.sin(angle) * 95);
    moonLight.intensity = 0.92 * nightFactor;
    nightAmbient.intensity = 0.72 * nightFactor;
    for (const entry of nightMaterials) entry.material.emissiveIntensity = THREE.MathUtils.lerp(entry.day, entry.night, nightFactor);
    poolMaterial.opacity = 0.42 * Math.pow(nightFactor, 1.5);
  };

  // ---- ground, sea, quay --------------------------------------------------------------------------
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(1600, 1600),
    new THREE.MeshStandardMaterial({ color: 0x0b2236, roughness: 0.28, metalness: 0.15, emissive: 0x04121f, emissiveIntensity: 0.7 })
  );
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = -1.5;
  scene.add(sea);
  const land = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_BOUNDS * 2, WORLD_BOUNDS * 2), new THREE.MeshStandardMaterial({ color: 0x111923, roughness: 1 }));
  land.rotation.x = -Math.PI / 2;
  land.position.y = -0.06;
  land.receiveShadow = true;
  scene.add(land);

  const roadXs = [];
  const roadZs = [];
  for (let n = -ROAD_STEPS; n <= ROAD_STEPS; n++) {
    roadXs.push(n * GRID);
    roadZs.push(n * GRID);
  }
  const collisionBoxes = [];
  const buildingBounds = [];
  const buildingChunks = [];
  const mapRects = [];                    // footprints for the minimap (buildingBounds holds thin walls for the enterable shops)
  const interactables = [];
  const interiors = [];
  const robberies = [];

  for (const x of roadXs) addBox(scene, roadMaterial, x, 0, 0, halfRoad(x) * 2, 0.11, ROAD_REACH * 2, false);
  for (const z of roadZs) addBox(scene, roadMaterial, 0, 0.0004, z, ROAD_REACH * 2, 0.11, halfRoad(z) * 2, false);

  // quay: promenade ring + sea wall, everything outside is water
  const quayDepth = WORLD_BOUNDS - ROAD_REACH;
  const quay = [
    [0, -0.64, ROAD_REACH + quayDepth / 2, WORLD_BOUNDS * 2, 1.52, quayDepth],
    [0, -0.64, -(ROAD_REACH + quayDepth / 2), WORLD_BOUNDS * 2, 1.52, quayDepth],
    [ROAD_REACH + quayDepth / 2, -0.64, 0, quayDepth, 1.52, ROAD_REACH * 2],
    [-(ROAD_REACH + quayDepth / 2), -0.64, 0, quayDepth, 1.52, ROAD_REACH * 2]
  ];
  addInstances(scene, sidewalkMaterial, quay);
  const wallMaterial = new THREE.MeshStandardMaterial({ color: 0x35404c, roughness: 0.8 });
  const rim = WORLD_BOUNDS - 0.35;
  const walls = [
    [0, 0.55, rim, WORLD_BOUNDS * 2, 0.9, 0.7],
    [0, 0.55, -rim, WORLD_BOUNDS * 2, 0.9, 0.7],
    [rim, 0.55, 0, 0.7, 0.9, WORLD_BOUNDS * 2],
    [-rim, 0.55, 0, 0.7, 0.9, WORLD_BOUNDS * 2]
  ];
  addInstances(scene, wallMaterial, walls, box, { cast: false });
  const outer = WORLD_BOUNDS + 3;
  collisionBoxes.push(
    { minX: -outer, maxX: outer, minZ: WORLD_BOUNDS - 0.7, maxZ: outer },
    { minX: -outer, maxX: outer, minZ: -outer, maxZ: -WORLD_BOUNDS + 0.7 },
    { minX: WORLD_BOUNDS - 0.7, maxX: outer, minZ: -outer, maxZ: outer },
    { minX: -outer, maxX: -WORLD_BOUNDS + 0.7, minZ: -outer, maxZ: outer }
  );
  // bollard lamps along the sea wall
  const bollards = [];
  for (let t = -200; t <= 200; t += 20) {
    for (const [bx, bz] of [[t, WORLD_BOUNDS - 1.4], [t, -WORLD_BOUNDS + 1.4], [WORLD_BOUNDS - 1.4, t], [-WORLD_BOUNDS + 1.4, t]]) {
      bollards.push([bx, CURB_TOP + 0.45, bz, 0.22, 0.9, 0.22]);
    }
  }
  const lampMaterial = new THREE.MeshStandardMaterial({ color: 0xffe9bd, emissive: 0xffbd66, emissiveIntensity: 2.5 });
  nightMaterials.push({ material: lampMaterial, day: 0.2, night: 2.5 });
  addInstances(scene, lampMaterial, bollards);

  // harbour containers on the quay (south and east)
  const containerColors = [0x8c3227, 0x2d5f86, 0x6f7a32, 0xb27b2d, 0x4a4f63];
  const containerSpecs = [];
  const containerMesh = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.3 }), 14);
  const dummy = new THREE.Object3D();
  const containerSlots = [[-150, 210.4, 0], [-143.5, 210.4, 0], [-143.5, 210.4, 1], [-60, 210.4, 0], [90, 210.4, 0], [96.5, 210.4, 0],
    [210.4, -120, 1], [210.4, -113.5, 1], [210.4, 40, 0], [210.4, 46.5, 0], [210.4, 46.5, 1], [-210.4, -70, 1], [-210.4, 30, 0], [-210.4, 36.5, 0]];
  containerSlots.forEach(([cx, cz, level], i) => {
    const alongX = Math.abs(cz) > 200;
    const w = alongX ? 6 : 2.6;
    const d = alongX ? 2.6 : 6;
    dummy.position.set(cx, CURB_TOP + 1.2 + level * 2.4, cz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(w, 2.4, d);
    dummy.updateMatrix();
    containerMesh.setMatrixAt(i, dummy.matrix);
    containerMesh.setColorAt(i, new THREE.Color(containerColors[i % containerColors.length]));
    if (level === 0) collisionBoxes.push({ minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2 });
  });
  containerMesh.castShadow = true;
  containerMesh.receiveShadow = true;
  containerMesh.frustumCulled = false;
  scene.add(containerMesh);
  void containerSpecs;

  // ---- blocks ----------------------------------------------------------------------------------------
  const facade = makeFacadeTextures();
  const facadeMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: facade.map, emissive: 0xffffff, emissiveMap: facade.emissive, emissiveIntensity: 1.3,
    roughness: 0.82, vertexColors: true
  });
  nightMaterials.push({ material: facadeMaterial, day: 0.02, night: 2.2 });
  const tints = [0x4c5869, 0x665b57, 0x3d4d59, 0x635f6c, 0x78675d].map((hex) => new THREE.Color(hex).multiplyScalar(1.22));
  const chunkBuilders = new Map();
  const builderFor = (ix, iz) => {
    const key = `${Math.floor((ix + 5) / 2)},${Math.floor((iz + 5) / 2)}`;
    if (!chunkBuilders.has(key)) chunkBuilders.set(key, new GeometryBuilder());
    return chunkBuilders.get(key);
  };

  let seed = 8463;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const between = (a, b) => a + (b - a) * random();

  const slabSpecs = [];
  const plazaSpecs = [];
  const grassSpecs = [];
  const roofSpecs = [];
  const treeTrunks = [];
  const treeCrowns = [];
  const benchSpecs = [];
  const entryMaterial = new THREE.MeshStandardMaterial({ color: 0x48e8ff, emissive: 0x26cfff, emissiveIntensity: 2.4, roughness: 0.25 });
  const specialBuildings = new Map([
    ['-1,0', { id: 'harbor-mart', name: 'HARBOR MART', kind: 'CONVENIENCE STORE', reward: 420, shop: true, accent: '#5bf0b4', tint: 0x2f6f63, items: [
      { id: 'firstaid', label: 'FIRST AID KIT', cost: 90, detail: 'Restore 40 HP' },
      { id: 'ammo', label: 'AMMO PACK', cost: 120, detail: 'Refill 36 rounds' }
    ] }],
    ['0,-1', { id: 'blue-house', name: 'BLUE HOUSE', kind: 'RESIDENCE', reward: 280, accent: '#7fb0ff', tint: 0x3a5b94 }],
    ['1,0', { id: 'clinic', name: 'SAKURA CLINIC', kind: 'CLINIC / PHARMACY', reward: 520, shop: true, accent: '#ff9ccb', tint: 0x8a5a72, items: [
      { id: 'medkit', label: 'MEDICAL SUPPLIES', cost: 150, detail: 'Restore 65 HP or 80 Persona HP' },
      { id: 'trauma', label: 'TRAUMA CARE', cost: 260, detail: 'Restore all player HP' }
    ] }],
    ['-2,1', { id: 'gun-shop', name: 'NIGHT OWL ARMS', kind: 'GUN SHOP', reward: 780, shop: true, accent: '#ffb347', tint: 0x6b4a2c, items: [
      { id: 'pistol', label: 'PISTOL + AMMO', cost: 320, detail: 'Unlock firearm and 48 rounds' },
      { id: 'ammo', label: 'AMMO PACK', cost: 125, detail: 'Refill 36 rounds' }
    ] }],
    ['1,-2', { id: 'diner', name: 'MOONLIGHT DINER', kind: 'DINER', reward: 360, shop: true, accent: '#ffe27a', tint: 0x8b3b3b, items: [
      { id: 'meal', label: 'HOT MEAL', cost: 110, detail: 'Restore HP and boost speed / regen' },
      { id: 'coffee', label: 'COFFEE', cost: 65, detail: 'Short speed and stamina boost' }
    ] }],
    ['-2,-1', { id: 'pawnshop', name: 'TANAKA PAWNSHOP', kind: 'PAWNSHOP', reward: 610, shop: true, accent: '#b69bff', tint: 0x4b3f78, items: [
      { id: 'utility', label: 'UTILITY KIT', cost: 100, detail: 'Restore 30 HP and 15 Persona energy' },
      { id: 'ammo', label: 'AMMO PACK', cost: 140, detail: 'Refill 36 rounds' }
    ] }]
  ]);

  const placeBuilding = (ix, iz, cx, cz, w, d, floors, tint, extra = {}) => {
    const builder = builderFor(ix, iz);
    const uOffset = Math.floor(random() * 4) / 4;
    const vOffset = Math.floor(random() * 4) / 4;
    const height = floors * 3.2;
    const tiered = floors >= 8 && w >= 12 && d >= 12;
    const lower = tiered ? (floors - 3) * 3.2 : height;
    builder.box(cx, CURB_TOP, cz, w, lower, d, tint, uOffset, vOffset);
    if (tiered) builder.box(cx, CURB_TOP + lower, cz, w * 0.64, height - lower, d * 0.64, tint, uOffset, vOffset);
    const bounds = { minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2, minY: 0, maxY: height + CURB_TOP, ...extra };
    collisionBoxes.push(bounds);
    buildingBounds.push(bounds);
    mapRects.push(bounds);
    const roofW = tiered ? w * 0.64 : w;
    const roofD = tiered ? d * 0.64 : d;
    const roofY = CURB_TOP + height;
    const units = 1 + Math.floor(random() * 3);
    for (let u = 0; u < units; u++) {
      roofSpecs.push([cx + between(-roofW / 2 + 1.5, roofW / 2 - 1.5), roofY + 0.5, cz + between(-roofD / 2 + 1.5, roofD / 2 - 1.5), between(1.2, 2.2), 1, between(1, 1.8)]);
    }
    return bounds;
  };

  const addTree = (x, z) => {
    const scale = between(0.85, 1.25);
    treeTrunks.push([x, CURB_TOP + 1.4 * scale, z, 0.5, 2.8 * scale, 0.5]);
    treeCrowns.push([x, CURB_TOP + 3.5 * scale, z, 2.1 * scale, 1.75 * scale, 2.1 * scale, random() * 6]);
    collisionBoxes.push({ minX: x - 0.36, maxX: x + 0.36, minZ: z - 0.36, maxZ: z + 0.36 });
  };

  const poleSpecs = [];
  const armSpecs = [];
  const lampSpecs = [];
  const poolSpecs = [];
  const addStreetLight = (poleX, poleZ, towardX, towardZ) => {
    poleSpecs.push([poleX, CURB_TOP + 3.9, poleZ, 0.17, 7.8, 0.17]);
    const armLength = 2.1;
    armSpecs.push([poleX + towardX * armLength / 2, CURB_TOP + 7.75, poleZ + towardZ * armLength / 2, towardX ? armLength : 0.14, 0.14, towardZ ? armLength : 0.14]);
    const lampX = poleX + towardX * (armLength - 0.15);
    const lampZ = poleZ + towardZ * (armLength - 0.15);
    lampSpecs.push([lampX, CURB_TOP + 7.62, lampZ, towardX ? 0.62 : 0.34, 0.14, towardZ ? 0.62 : 0.34]);
    poolSpecs.push([lampX + towardX * 2.0, ROAD_TOP + 0.02, lampZ + towardZ * 2.0, 9.5, 1, 9.5]);
    collisionBoxes.push({ minX: poleX - 0.25, maxX: poleX + 0.25, minZ: poleZ - 0.25, maxZ: poleZ + 0.25 });
  };

  for (let ix = -ROAD_STEPS; ix < ROAD_STEPS; ix++) {
    for (let iz = -ROAD_STEPS; iz < ROAD_STEPS; iz++) {
      const x0 = ix * GRID + halfRoad(ix * GRID);
      const x1 = (ix + 1) * GRID - halfRoad((ix + 1) * GRID);
      const z0 = iz * GRID + halfRoad(iz * GRID);
      const z1 = (iz + 1) * GRID - halfRoad((iz + 1) * GRID);
      slabSpecs.push([(x0 + x1) / 2, CURB_TOP / 2 - 0.03, (z0 + z1) / 2, x1 - x0, CURB_TOP + 0.06, z1 - z0]);
      const lx0 = x0 + SIDEWALK;
      const lx1 = x1 - SIDEWALK;
      const lz0 = z0 + SIDEWALK;
      const lz1 = z1 - SIDEWALK;
      const lotW = lx1 - lx0;
      const lotD = lz1 - lz0;
      const lcx = (lx0 + lx1) / 2;
      const lcz = (lz0 + lz1) / 2;
      plazaSpecs.push([lcx, CURB_TOP + 0.004, lcz, lotW, 0.008, lotD]);
      const special = specialBuildings.get(`${ix},${iz}`);
      let keepClear = null;
      if (special) {
        const doorSign = special.id === 'harbor-mart' ? -1 : 1;
        const w = 14;
        const d = 11;
        const frontZ = lcz + doorSign * d / 2;
        // ---- an enterable shop: hollow ground floor (walls with a door gap, ceiling slab) and solid floors above ----
        const T = 0.3;                                   // wall thickness
        const H = 3.4;                                   // ground floor height
        const gap = 2.8;                                 // door opening
        const tint = new THREE.Color(special.tint).multiplyScalar(1.15);
        const shopBuilder = new GeometryBuilder();
        const uOff = Math.floor(random() * 4) / 4;
        const vOff = Math.floor(random() * 4) / 4;
        const wall = (x, z, sx, sz, y0 = CURB_TOP, height = H, collide = true) => {
          shopBuilder.box(x, y0, z, sx, height, sz, tint, uOff, vOff);
          buildingBounds.push({ minX: x - sx / 2, maxX: x + sx / 2, minZ: z - sz / 2, maxZ: z + sz / 2, minY: y0 - CURB_TOP, maxY: y0 + height, shop: true, thin: true });
          if (collide) collisionBoxes.push({ minX: x - sx / 2, maxX: x + sx / 2, minZ: z - sz / 2, maxZ: z + sz / 2 });
        };
        const backZ = lcz - doorSign * (d / 2 - T / 2);
        const frontWallZ = lcz + doorSign * (d / 2 - T / 2);
        const pieceW = (w - 2 * T - gap) / 2;
        wall(lcx - w / 2 + T / 2, lcz, T, d);                                            // left wall
        wall(lcx + w / 2 - T / 2, lcz, T, d);                                            // right wall
        wall(lcx, backZ, w - 2 * T, T);                                                  // back wall
        wall(lcx - gap / 2 - pieceW / 2, frontWallZ, pieceW, T);                         // front wall, left of the door
        wall(lcx + gap / 2 + pieceW / 2, frontWallZ, pieceW, T);                         // front wall, right of the door
        wall(lcx, frontWallZ, gap, T, CURB_TOP + 2.7, H - 2.7, false);                   // lintel above the door
        wall(lcx, lcz, w, d, CURB_TOP + H - 0.3, 0.3, false);                            // ceiling slab
        wall(lcx, lcz, w, d, CURB_TOP + H, 6.0, false);                                  // floors above (solid)
        const shopGeometry = shopBuilder.build();
        const shopMesh = new THREE.Mesh(shopGeometry, facadeMaterial);
        shopMesh.castShadow = true;
        shopMesh.receiveShadow = true;
        scene.add(shopMesh);
        shopMesh.userData.center = shopGeometry.boundingSphere.center;
        buildingChunks.push(shopMesh);
        mapRects.push({ minX: lcx - w / 2, maxX: lcx + w / 2, minZ: lcz - d / 2, maxZ: lcz + d / 2, shop: true });
        // door frame glow and two sliding glass panels that open when someone walks up
        for (const side of [-1, 1]) addBox(scene, entryMaterial, lcx + side * (gap / 2 + 0.05), CURB_TOP + 1.35, frontZ + doorSign * 0.05, 0.1, 2.7, 0.12, false);
        addBox(scene, entryMaterial, lcx, CURB_TOP + 2.72, frontZ + doorSign * 0.05, gap + 0.2, 0.1, 0.12, false);
        const doorGlass = new THREE.MeshStandardMaterial({ color: 0x9fd8e8, transparent: true, opacity: 0.35, roughness: 0.1, metalness: 0.4, depthWrite: false });
        const panels = [-1, 1].map((side) => {
          const panel = addBox(scene, doorGlass, lcx + side * gap / 4, CURB_TOP + 1.3, frontZ + doorSign * 0.08, gap / 2, 2.6, 0.06, false);
          return { mesh: panel, side, closedX: lcx + side * gap / 4 };
        });
        const interior = createInterior({
          scene, cx: lcx, cz: lcz, doorSign, curb: CURB_TOP, height: H, innerW: w - 2 * T, innerD: d - 2 * T,
          special, collisionBoxes, interactables, nightMaterials
        });
        interiors.push({ ...interior, panels, gap, building: special.id, centre: new THREE.Vector3(lcx, 0, lcz), doorCentre: new THREE.Vector3(lcx, 0, frontZ) });
        // storefront glow and sign
        const glass = new THREE.MeshStandardMaterial({ color: 0x0c1a24, emissive: new THREE.Color(special.accent), emissiveIntensity: 0.9, roughness: 0.2 });
        nightMaterials.push({ material: glass, day: 0.2, night: 1.1 });
        addBox(scene, glass, lcx - 4.2, CURB_TOP + 1.5, frontZ + doorSign * 0.06, 3.6, 2.1, 0.1, false);
        addBox(scene, glass, lcx + 4.2, CURB_TOP + 1.5, frontZ + doorSign * 0.06, 3.6, 2.1, 0.1, false);
        const signMaterial = new THREE.MeshBasicMaterial({ map: makeSignTexture(special.name, special.accent), toneMapped: false });
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.7), signMaterial);
        sign.position.set(lcx, CURB_TOP + 3.9, frontZ + doorSign * 0.12);
        if (doorSign < 0) sign.rotation.y = Math.PI;
        scene.add(sign);
        const markerZ = lcz + doorSign * 8;
        const marker = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.07, 8, 28), entryMaterial);
        marker.rotation.x = -Math.PI / 2;
        marker.position.set(lcx, CURB_TOP + 0.03, markerZ);
        scene.add(marker);
        robberies.push({
          ...special,
          position: new THREE.Vector3(lcx, 0, markerZ),
          marker,
          cooldown: 0,
          duration: special.shop ? 4.5 : 5.5,
          active: false,
          progress: 0
        });
        keepClear = { x: lcx, z: markerZ, r: 6 };
      } else if ((ix * 7 + iz * 13 + 40) % 11 === 0) {
        // small park: lawn, path, benches and a ring of trees
        grassSpecs.push([lcx, CURB_TOP + 0.012, lcz, lotW - 0.6, 0.02, lotD - 0.6]);
        plazaSpecs.push([lcx, CURB_TOP + 0.03, lcz, 1.8, 0.01, lotD - 0.6]);
        plazaSpecs.push([lcx, CURB_TOP + 0.03, lcz, lotW - 0.6, 0.01, 1.8]);
        for (let t = 0; t < 7; t++) addTree(lcx + between(-lotW / 2 + 2, lotW / 2 - 2) * (t % 2 ? 1 : 0.9), lcz + between(-lotD / 2 + 2, lotD / 2 - 2));
        for (const [bx, bz, rot] of [[lcx + 2.6, lcz + 1.6, 0], [lcx - 2.6, lcz - 1.6, 0], [lcx + 1.6, lcz - 2.6, Math.PI / 2]]) {
          benchSpecs.push([bx, CURB_TOP + 0.35, bz, 1.7, 0.7, 0.55, rot]);
          collisionBoxes.push({ minX: bx - 0.9, maxX: bx + 0.9, minZ: bz - 0.4, maxZ: bz + 0.4 });
        }
      } else {
        const layout = random();
        const tint = () => tints[Math.floor(random() * tints.length)];
        const floorsFor = () => 3 + Math.floor(random() * 9);
        if (layout < 0.42) {
          const w = Math.min(lotW - between(0.5, 3), 22);
          const d = Math.min(lotD - between(0.5, 3), 20);
          placeBuilding(ix, iz, lcx + between(-0.6, 0.6), lcz + between(-0.6, 0.6), w, d, floorsFor(), tint());
        } else if (layout < 0.84) {
          const alongX = lotW >= lotD;
          const gap = 2.6;
          const span = (alongX ? lotW : lotD) - gap;
          const first = span * between(0.42, 0.58);
          const second = span - first;
          const cross = alongX ? lotD : lotW;
          const startPos = (alongX ? lx0 : lz0);
          const widths = [first, second];
          let cursor = startPos;
          for (let b = 0; b < 2; b++) {
            const length = widths[b];
            const depth = Math.min(cross - between(0.5, 4), 17);
            const along = cursor + length / 2;
            const center = alongX ? [along, lcz + between(-0.8, 0.8)] : [lcx + between(-0.8, 0.8), along];
            placeBuilding(ix, iz, center[0], center[1], alongX ? length : depth, alongX ? depth : length, floorsFor(), tint());
            cursor += length + gap;
          }
        } else {
          // mid-rise with an open plaza and trees on the open side
          const w = lotW * 0.62;
          const d = Math.min(lotD - 1.5, 18);
          const left = random() > 0.5;
          const bx = left ? lx0 + w / 2 : lx1 - w / 2;
          placeBuilding(ix, iz, bx, lcz, w, d, 4 + Math.floor(random() * 6), tint());
          const px = left ? lx1 - (lotW - w) / 2 : lx0 + (lotW - w) / 2;
          addTree(px, lcz - lotD / 4);
          addTree(px, lcz + lotD / 4);
        }
      }

      // trees along the curb and street lights at mid block
      const sides = [
        { axis: 'z', fixed: x0, from: z0, to: z1, inward: 1, road: -1 },   // west edge, road at -x
        { axis: 'z', fixed: x1, from: z0, to: z1, inward: -1, road: 1 },   // east edge, road at +x
        { axis: 'x', fixed: z0, from: x0, to: x1, inward: 1, road: -1 },   // north edge (-z)
        { axis: 'x', fixed: z1, from: x0, to: x1, inward: -1, road: 1 }    // south edge (+z)
      ];
      for (const side of sides) {
        const length = side.to - side.from;
        const mid = (side.from + side.to) / 2;
        for (const t of [0.27, 0.73]) {
          const along = side.from + length * t;
          const across = side.fixed + side.inward * 2.5;
          const tx = side.axis === 'z' ? across : along;
          const tz = side.axis === 'z' ? along : across;
          if (keepClear && Math.hypot(tx - keepClear.x, tz - keepClear.z) < keepClear.r) continue;
          addTree(tx, tz);
        }
        const poleAcross = side.fixed + side.inward * 0.75;
        if (side.axis === 'z') addStreetLight(poleAcross, mid, side.road, 0);
        else addStreetLight(mid, poleAcross, 0, side.road);
      }
    }
  }

  // merged building chunks
  const cameraBlockers = [];
  for (const builder of chunkBuilders.values()) {
    const geometry = builder.build();
    const mesh = new THREE.Mesh(geometry, facadeMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    mesh.userData.center = geometry.boundingSphere.center;
    buildingChunks.push(mesh);
  }

  addInstances(scene, sidewalkMaterial, slabSpecs);
  addInstances(scene, plazaMaterial, plazaSpecs);
  addInstances(scene, grassMaterial, grassSpecs);
  addInstances(scene, new THREE.MeshStandardMaterial({ color: 0x4b525c, roughness: 0.7 }), roofSpecs, box, { cast: true });
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: 0x59483c, roughness: 1 });
  const crownMaterial = new THREE.MeshStandardMaterial({ color: 0x2a5547, roughness: 0.95, flatShading: true });
  addInstances(scene, trunkMaterial, treeTrunks);
  addInstances(scene, crownMaterial, treeCrowns, new THREE.IcosahedronGeometry(1, 0));
  addInstances(scene, new THREE.MeshStandardMaterial({ color: 0x6b5a45, roughness: 0.9 }), benchSpecs);
  const poleMaterial = new THREE.MeshStandardMaterial({ color: 0x303b45, metalness: 0.55, roughness: 0.42 });
  addInstances(scene, poleMaterial, poleSpecs);
  addInstances(scene, poleMaterial, armSpecs);
  addInstances(scene, lampMaterial, lampSpecs);
  const flatPlane = new THREE.PlaneGeometry(1, 1);
  flatPlane.rotateX(-Math.PI / 2);
  const pools = addInstances(scene, poolMaterial, poolSpecs, flatPlane, { receive: false });
  pools.renderOrder = 2;

  // ---- road markings --------------------------------------------------------------------------------
  const whiteMarks = [];
  const yellowMarks = [];
  const markY = ROAD_TOP + 0.012;
  const mark = (list, x, z, sx, sz) => list.push([x, markY, z, sx, 1, sz]);
  const laneOffset = (v) => halfRoad(v) / 2;
  const medians = [];
  const sortedZ = roadZs;
  const markSegments = (alongZ) => {
    const roads = alongZ ? roadXs : roadZs;
    const cross = alongZ ? roadZs : roadXs;
    for (const r of roads) {
      const hr = halfRoad(r);
      for (let k = 0; k < cross.length - 1; k++) {
        const a = cross[k] + halfRoad(cross[k]);
        const b = cross[k + 1] - halfRoad(cross[k + 1]);
        const mid = (a + b) / 2;
        const length = b - a;
        const put = (list, across, from, to, thickness) => {
          const c = (from + to) / 2;
          const len = to - from;
          if (len <= 0.2) return;
          if (alongZ) mark(list, r + across, c, thickness, len); else mark(list, c, r + across, len, thickness);
        };
        put(whiteMarks, -(hr - 0.45), a + 5.5, b - 5.5, 0.16);
        put(whiteMarks, hr - 0.45, a + 5.5, b - 5.5, 0.16);
        const dashFrom = a + 7;
        const dashTo = b - 7;
        const centers = r === 0 ? [-hr / 2, hr / 2] : [0];
        for (const across of centers) {
          for (let p = dashFrom; p + 2.4 <= dashTo; p += 5) put(whiteMarks, across, p, p + 2.4, 0.14);
        }
        if (r === 0) {
          const medianLength = length - 18;
          put(yellowMarks, -0.25, a + 5.5, b - 5.5, 0.12);
          put(yellowMarks, 0.25, a + 5.5, b - 5.5, 0.12);
          if (medianLength >= 4) {
            const w = 1.35;
            const spec = alongZ ? [r, 0.2, mid, w, 0.4, medianLength] : [mid, 0.2, r, medianLength, 0.4, w];
            medians.push(spec);
            collisionBoxes.push(alongZ
              ? { minX: r - w / 2, maxX: r + w / 2, minZ: mid - medianLength / 2, maxZ: mid + medianLength / 2 }
              : { minX: mid - medianLength / 2, maxX: mid + medianLength / 2, minZ: r - w / 2, maxZ: r + w / 2 });
          }
        }
      }
    }
  };
  markSegments(true);
  markSegments(false);
  void sortedZ;
  for (const x of roadXs) {
    for (const z of roadZs) {
      const hx = halfRoad(x);
      const hz = halfRoad(z);
      const arms = [
        { exists: x < ROAD_REACH - 10, dx: 1, dz: 0 },
        { exists: x > -ROAD_REACH + 10, dx: -1, dz: 0 },
        { exists: z < ROAD_REACH - 10, dx: 0, dz: 1 },
        { exists: z > -ROAD_REACH + 10, dx: 0, dz: -1 }
      ];
      for (const arm of arms) {
        if (!arm.exists) continue;
        if (arm.dx) {
          const cx = x + arm.dx * (hx + 2.3);
          for (let zz = z - hz + 1.3; zz <= z + hz - 1.2; zz += 1.15) mark(whiteMarks, cx, zz, 3.3, 0.55);
          // stop line for traffic entering the junction from this arm (right-hand traffic)
          const lineX = x + arm.dx * (hx + 5.2);
          if (arm.dx > 0) mark(whiteMarks, lineX, z - hz / 2, 0.4, hz - 0.9); else mark(whiteMarks, lineX, z + hz / 2, 0.4, hz - 0.9);
        } else {
          const cz = z + arm.dz * (hz + 2.3);
          for (let xx = x - hx + 1.3; xx <= x + hx - 1.2; xx += 1.15) mark(whiteMarks, xx, cz, 0.55, 3.3);
          const lineZ = z + arm.dz * (hz + 5.2);
          if (arm.dz > 0) mark(whiteMarks, x + hx / 2, lineZ, hx - 0.9, 0.4); else mark(whiteMarks, x - hx / 2, lineZ, hx - 0.9, 0.4);
        }
      }
    }
  }
  addInstances(scene, lineMaterial, whiteMarks, flatPlane, { receive: false });
  addInstances(scene, yellowLineMaterial, yellowMarks, flatPlane, { receive: false });
  addInstances(scene, sidewalkMaterial, medians);

  // ---- destructible props (barrels / crates) on corner sidewalks, never in the roadway ------------
  const destructibles = [];
  let explosionHandler = null;
  let propIndex = 0;
  for (const x of roadXs.filter((value) => Math.abs(value) <= 80)) {
    for (const z of roadZs.filter((value) => Math.abs(value) <= 80)) {
      const explosive = propIndex++ % 7 === 0;
      const position = new THREE.Vector3(x + halfRoad(x) + 1.5, CURB_TOP, z - halfRoad(z) - 1.5);
      const group = new THREE.Group();
      group.position.copy(position);
      const material = new THREE.MeshStandardMaterial({
        color: explosive ? 0x8c3227 : 0x735b42,
        emissive: explosive ? 0x5c1008 : 0x241307,
        emissiveIntensity: explosive ? 0.55 : 0,
        roughness: 0.88,
        transparent: true
      });
      if (explosive) {
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 1.25, 12), material);
        barrel.position.y = 0.63;
        barrel.castShadow = true;
        group.add(barrel);
        for (const y of [0.27, 0.99]) {
          const band = new THREE.Mesh(new THREE.TorusGeometry(0.43, 0.035, 6, 12), new THREE.MeshStandardMaterial({ color: 0xe7bd66, metalness: 0.65, roughness: 0.4 }));
          band.rotation.x = Math.PI / 2;
          band.position.y = y;
          group.add(band);
        }
      } else {
        for (const [px, py, pz, sx, sy, sz] of [
          [0, 0.42, 0, 0.85, 0.82, 0.85],
          [-0.08, 1.08, 0, 0.72, 0.5, 0.72],
          [0, 1.5, 0, 0.35, 0.32, 0.35]
        ]) {
          addBox(group, material, px, py, pz, sx, sy, sz);
        }
      }
      scene.add(group);
      const collision = { minX: position.x - 0.55, maxX: position.x + 0.55, minZ: position.z - 0.55, maxZ: position.z + 0.55, active: true };
      collisionBoxes.push(collision);
      destructibles.push({
        group, position: group.position, spawnPosition: position.clone(), collision, material,
        hp: 140, maxHp: 140, explosive,
        velocity: new THREE.Vector3(), angularVelocity: new THREE.Vector3(), destroyed: false, age: 0
      });
    }
  }

  const damageProps = (origin, radius, damage, force = 12, source = 'world') => {
    let damaged = 0;
    for (const prop of destructibles) {
      if (prop.destroyed) continue;
      const offset = prop.position.clone().sub(origin).setY(0);
      const distance = offset.length();
      if (distance > radius) continue;
      const falloff = Math.max(0.35, 1 - distance / radius);
      prop.hp = Math.max(0, prop.hp - damage * falloff);
      damaged++;
      if (prop.hp > 0) continue;
      prop.destroyed = true;
      prop.age = 0;
      prop.collision.active = false;
      prop.material.depthWrite = false;
      const direction = distance > 0.01 ? offset.normalize() : new THREE.Vector3(1, 0, 0);
      prop.velocity.copy(direction).multiplyScalar(force * falloff * 0.12);
      prop.velocity.y = Math.max(2.5, force * falloff * 0.09);
      prop.angularVelocity.set((Math.random() - 0.5) * 5, (Math.random() - 0.5) * 5, (Math.random() - 0.5) * 5);
      if (prop.explosive) explosionHandler?.(prop.position.clone(), source);
    }
    return damaged;
  };

  const resetProps = () => {
    for (const prop of destructibles) {
      prop.destroyed = false;
      prop.age = 0;
      prop.hp = prop.maxHp;
      prop.velocity.set(0, 0, 0);
      prop.angularVelocity.set(0, 0, 0);
      prop.position.copy(prop.spawnPosition);
      prop.group.rotation.set(0, 0, 0);
      prop.group.visible = true;
      prop.material.opacity = 1;
      prop.material.depthWrite = true;
      prop.collision.active = true;
    }
    for (const location of robberies) {
      location.cooldown = 0;
      location.active = false;
      location.progress = 0;
    }
    for (const item of interactables) {
      item.on = false;
      item.cooldown = 0;
    }
    for (const room of interiors) room.setLights(true);
    timeOfDay = 19.75;
    updateLighting(0, null);
  };

  // ---- collision grid (numeric keys, no per-query allocations) ----------------------------------------
  const colliderCellSize = 40;
  const cellKey = (x, z) => (x + 16) * 64 + (z + 16);
  const colliderGrid = new Map();
  for (const bounds of collisionBoxes) {
    const minCellX = Math.floor(bounds.minX / colliderCellSize);
    const maxCellX = Math.floor(bounds.maxX / colliderCellSize);
    const minCellZ = Math.floor(bounds.minZ / colliderCellSize);
    const maxCellZ = Math.floor(bounds.maxZ / colliderCellSize);
    for (let x = minCellX; x <= maxCellX; x++) {
      for (let z = minCellZ; z <= maxCellZ; z++) {
        const key = cellKey(x, z);
        if (!colliderGrid.has(key)) colliderGrid.set(key, []);
        colliderGrid.get(key).push(bounds);
      }
    }
  }
  const foundBounds = [];
  let queryId = 0;
  const nearbyBounds = (position, halfX, halfZ) => {
    foundBounds.length = 0;
    queryId++;
    const minCellX = Math.floor((position.x - halfX) / colliderCellSize);
    const maxCellX = Math.floor((position.x + halfX) / colliderCellSize);
    const minCellZ = Math.floor((position.z - halfZ) / colliderCellSize);
    const maxCellZ = Math.floor((position.z + halfZ) / colliderCellSize);
    for (let x = minCellX; x <= maxCellX; x++) {
      for (let z = minCellZ; z <= maxCellZ; z++) {
        const cell = colliderGrid.get(cellKey(x, z));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) {
          const bounds = cell[i];
          if (bounds._q === queryId) continue;
          bounds._q = queryId;
          foundBounds.push(bounds);
        }
      }
    }
    return foundBounds;
  };
  const resolveRectangle = (position, halfX, halfZ, velocity) => {
    let collided = false;
    for (const bounds of nearbyBounds(position, halfX, halfZ)) {
      if (bounds.active === false) continue;
      const overlapX = Math.min(position.x + halfX - bounds.minX, bounds.maxX - (position.x - halfX));
      const overlapZ = Math.min(position.z + halfZ - bounds.minZ, bounds.maxZ - (position.z - halfZ));
      if (overlapX <= 0 || overlapZ <= 0) continue;
      collided = true;
      if (overlapX < overlapZ) {
        position.x += position.x < (bounds.minX + bounds.maxX) / 2 ? -overlapX : overlapX;
        if (velocity) velocity.x = 0;
      } else {
        position.z += position.z < (bounds.minZ + bounds.maxZ) / 2 ? -overlapZ : overlapZ;
        if (velocity) velocity.z = 0;
      }
    }
    return collided;
  };
  const resolveCircle = (position, radius, velocity) => {
    let collided = false;
    for (const bounds of nearbyBounds(position, radius, radius)) {
      if (bounds.active === false) continue;
      const nearestX = THREE.MathUtils.clamp(position.x, bounds.minX, bounds.maxX);
      const nearestZ = THREE.MathUtils.clamp(position.z, bounds.minZ, bounds.maxZ);
      let dx = position.x - nearestX;
      let dz = position.z - nearestZ;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq >= radius * radius) continue;
      collided = true;
      if (distanceSq < 1e-8) {
        const left = Math.abs(position.x - bounds.minX);
        const right = Math.abs(bounds.maxX - position.x);
        const back = Math.abs(position.z - bounds.minZ);
        const front = Math.abs(bounds.maxZ - position.z);
        const smallest = Math.min(left, right, back, front);
        if (smallest === left) { position.x = bounds.minX - radius - 0.01; dx = -1; dz = 0; }
        else if (smallest === right) { position.x = bounds.maxX + radius + 0.01; dx = 1; dz = 0; }
        else if (smallest === back) { position.z = bounds.minZ - radius - 0.01; dx = 0; dz = -1; }
        else { position.z = bounds.maxZ + radius + 0.01; dx = 0; dz = 1; }
        if (velocity) {
          if (dx) velocity.x = 0;
          if (dz) velocity.z = 0;
        }
        continue;
      }
      const inverseLength = 1 / Math.sqrt(distanceSq);
      dx *= inverseLength;
      dz *= inverseLength;
      const penetration = radius - Math.sqrt(distanceSq) + 0.01;
      position.x += dx * penetration;
      position.z += dz * penetration;
      if (velocity && velocity.x * dx + velocity.z * dz < 0) {
        velocity.x = 0;
        velocity.z = 0;
      }
    }
    return collided;
  };

  // Segment vs building boxes (slab test). Returns the entry fraction t in [0,1], or 1 when clear.
  const segmentBuildingHit = (sx, sy, sz, ex, ey, ez, from = 0, to = 1) => {
    const dx = ex - sx;
    const dy = ey - sy;
    const dz = ez - sz;
    const minX = Math.min(sx, ex);
    const maxX = Math.max(sx, ex);
    const minZ = Math.min(sz, ez);
    const maxZ = Math.max(sz, ez);
    let best = 1;
    for (let i = 0; i < buildingBounds.length; i++) {
      const b = buildingBounds[i];
      if (b.maxX < minX || b.minX > maxX || b.maxZ < minZ || b.minZ > maxZ) continue;
      let t0 = from;
      let t1 = Math.min(to, best);
      // x
      if (Math.abs(dx) < 1e-9) { if (sx < b.minX || sx > b.maxX) continue; }
      else {
        let a = (b.minX - sx) / dx;
        let c = (b.maxX - sx) / dx;
        if (a > c) { const tmp = a; a = c; c = tmp; }
        t0 = Math.max(t0, a); t1 = Math.min(t1, c);
        if (t0 > t1) continue;
      }
      if (Math.abs(dy) < 1e-9) { if (sy < b.minY || sy > b.maxY) continue; }
      else {
        let a = (b.minY - sy) / dy;
        let c = (b.maxY - sy) / dy;
        if (a > c) { const tmp = a; a = c; c = tmp; }
        t0 = Math.max(t0, a); t1 = Math.min(t1, c);
        if (t0 > t1) continue;
      }
      if (Math.abs(dz) < 1e-9) { if (sz < b.minZ || sz > b.maxZ) continue; }
      else {
        let a = (b.minZ - sz) / dz;
        let c = (b.maxZ - sz) / dz;
        if (a > c) { const tmp = a; a = c; c = tmp; }
        t0 = Math.max(t0, a); t1 = Math.min(t1, c);
        if (t0 > t1) continue;
      }
      if (t0 < best) best = t0;
    }
    return best;
  };
  const hasLineOfSight = (start, end) => segmentBuildingHit(start.x, start.y, start.z, end.x, end.y, end.z, 0.02, 0.98) >= 0.98;

  const surfaceHeight = (x, z) => {
    if (Math.abs(x) > ROAD_REACH || Math.abs(z) > ROAD_REACH) return CURB_TOP;
    const rx = Math.round(x / GRID) * GRID;
    const rz = Math.round(z / GRID) * GRID;
    return Math.abs(x - rx) < halfRoad(rx) || Math.abs(z - rz) < halfRoad(rz) ? ROAD_TOP : CURB_TOP;
  };

  const nearestInteractable = (position, extra = 0) => {
    let best = null;
    let bestDistance = Infinity;
    for (const item of interactables) {
      const distance = Math.hypot(item.position.x - position.x, item.position.z - position.z);
      if (distance < item.radius + extra && distance < bestDistance) {
        best = item;
        bestDistance = distance;
      }
    }
    return best;
  };
  // Returns a description of what happened; main.js turns it into gameplay (sit, shop, sleep, heal, ...).
  const useInteractable = (item) => {
    switch (item.kind) {
      case 'tv':
      case 'jukebox':
        item.on = !item.on;
        return { type: 'toggle', message: `${item.kind === 'tv' ? 'TV' : 'JUKEBOX'} ${item.on ? 'ON' : 'OFF'}`, item };
      case 'lights': {
        const room = interiors.find((entry) => entry.building === item.building);
        const on = !room.state.lightsOn;
        room.setLights(on);
        return { type: 'toggle', message: `LIGHTS ${on ? 'ON' : 'OFF'}`, item };
      }
      case 'sit': return { type: 'sit', seat: { position: item.position.clone(), yaw: item.yaw, drop: item.drop ?? 0.38 }, item };
      case 'shop': return { type: 'shop', shopId: item.building, item };
      case 'sleep': return { type: 'sleep', hours: 8, item };
      case 'heal': return { type: 'heal', item };
      case 'drink':
        if (item.cooldown > 0) return { type: 'wait', message: `EMPTY — RESTOCKING (${Math.ceil(item.cooldown)}S)`, item };
        item.cooldown = 45;
        return { type: 'drink', amount: item.id === 'cabinet' ? 35 : 25, item };
      default: return { type: 'none', item };
    }
  };
  const skipTime = (hours) => {
    timeOfDay = THREE.MathUtils.euclideanModulo(timeOfDay + hours, 24);
    updateLighting(0, null);
  };

  let activeQuality = { drawRadius: Infinity, shadowMapSize: 2048, shadowRange: 62 };
  updateLighting(0, null);
  const markerRange = () => activeQuality.drawRadius * activeQuality.drawRadius;

  return {
    setQuality(preset) {
      activeQuality = preset;
      const range = preset.shadowRange ?? 62;
      sun.shadow.camera.left = -range;
      sun.shadow.camera.right = range;
      sun.shadow.camera.top = range;
      sun.shadow.camera.bottom = -range;
      sun.shadow.camera.updateProjectionMatrix();
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
      sun.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
      shadowSnap = Math.max(0.5, range * 2 / preset.shadowMapSize * 12);
      sun.shadow.needsUpdate = true;
      facade.map.anisotropy = facade.emissive.anisotropy = preset.anisotropy ?? 4;
      pools.visible = preset.lightPools !== false;
    },
    update(dt, elapsed = 0, playerPosition = null) {
      updateLighting(dt, playerPosition);
      const range = markerRange();
      if (playerPosition) {
        const reach = activeQuality.drawRadius + 45;
        for (const chunk of buildingChunks) {
          const center = chunk.userData.center;
          const dx = center.x - playerPosition.x;
          const dz = center.z - playerPosition.z;
          chunk.visible = dx * dx + dz * dz < reach * reach;
        }
      }
      for (const room of interiors) {
        const dx = playerPosition ? room.centre.x - playerPosition.x : 999;
        const dz = playerPosition ? room.centre.z - playerPosition.z : 999;
        const distance = Math.hypot(dx, dz);
        room.update(dt, nightFactor, distance < 55, distance < 24);
        // sliding glass doors open for anyone nearby (the opening itself is always passable)
        const ddx = playerPosition ? room.doorCentre.x - playerPosition.x : 99;
        const ddz = playerPosition ? room.doorCentre.z - playerPosition.z : 99;
        const target = Math.hypot(ddx, ddz) < 4.2 ? 1 : 0;
        for (const panel of room.panels) {
          panel.open = (panel.open ?? 0) + (target - (panel.open ?? 0)) * Math.min(1, dt * 5);
          panel.mesh.position.x = panel.closedX + panel.side * panel.open * room.gap / 2;
        }
      }
      for (const location of robberies) {
        const inRange = !playerPosition || location.position.distanceToSquared(playerPosition) <= range;
        location.marker.visible = inRange;
        if (inRange) location.marker.scale.setScalar(1 + Math.sin(elapsed * 3.2) * 0.08);
      }
      for (const prop of destructibles) {
        const inRange = !playerPosition || prop.position.distanceToSquared(playerPosition) <= range;
        prop.group.visible = inRange && (!prop.destroyed || prop.age < 5);
        if (!prop.destroyed || !prop.group.visible) continue;
        prop.age += dt;
        prop.velocity.y -= 16 * dt;
        prop.position.addScaledVector(prop.velocity, dt);
        prop.group.rotation.x += prop.angularVelocity.x * dt;
        prop.group.rotation.y += prop.angularVelocity.y * dt;
        prop.group.rotation.z += prop.angularVelocity.z * dt;
        prop.velocity.multiplyScalar(Math.exp(-1.5 * dt));
        prop.angularVelocity.multiplyScalar(Math.exp(-1.8 * dt));
        const floor = prop.spawnPosition.y;
        if (prop.position.y < floor) {
          prop.position.y = floor;
          if (prop.velocity.y < -1) prop.velocity.y *= -0.18;
          else prop.velocity.y = 0;
        }
        if (prop.age > 2) prop.material.opacity = Math.max(0, 1 - (prop.age - 2) / 3);
        if (prop.age >= 5) prop.group.visible = false;
      }
    },
    bounds: WORLD_BOUNDS,
    roadReach: ROAD_REACH,
    roadXs,
    roadZs,
    halfRoad,
    surfaceHeight,
    buildingBounds,
    mapRects,
    interactables,
    nearestInteractable,
    useInteractable,
    skipTime,
    robberies,
    destructibles,
    damageProps,
    setExplosionHandler(handler) { explosionHandler = handler; },
    hasLineOfSight,
    // fraction (0..1) along start->end where the segment first enters a building, 1 when clear
    segmentBuildingHit,
    reset: resetProps,
    get timeOfDay() { return timeOfDay; },
    get nightFactor() { return nightFactor; },
    get timeLabel() {
      const hour = Math.floor(timeOfDay);
      const minute = Math.floor((timeOfDay - hour) * 60);
      const period = nightFactor > 0.62 ? 'NIGHT' : nightFactor < 0.2 ? 'DAY' : (hour < 12 ? 'DAWN' : 'DUSK');
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} · ${period}`;
    },
    cameraBlockers,
    collisionBoxes,
    resolveCircle,
    resolveVehicle(position, halfWidth, halfLength, yaw, velocity) {
      const halfX = Math.abs(Math.cos(yaw)) * halfWidth + Math.abs(Math.sin(yaw)) * halfLength;
      const halfZ = Math.abs(Math.sin(yaw)) * halfWidth + Math.abs(Math.cos(yaw)) * halfLength;
      return resolveRectangle(position, halfX, halfZ, velocity);
    }
  };
}
