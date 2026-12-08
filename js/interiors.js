import * as THREE from 'three';
import { sfx } from './audio.js?v=2';

// Furnished interiors for the enterable shops. Each building gets a hand-laid room (local frame: x = sideways,
// z = from the door (-5.2) towards the back wall (+5.2), y = up from the floor) plus a list of interactables.
//
//   kind     what happens (handled by world.useInteractable / main.js)
//   sit      sit down on a chair / stool / sofa
//   shop     open the shop menu from the counter
//   sleep    sleep in a bed: skip the night, restore everything
//   heal     treatment bed in the clinic
//   drink    grab a drink from the fridge (+HP, cooldown)
//   tv       switch the television on / off
//   lights   ceiling lights on / off
//   jukebox  music on / off

const unit = new THREE.BoxGeometry(1, 1, 1);
const cylinder = new THREE.CylinderGeometry(0.5, 0.5, 1, 14);
const MELODY = [0, 4, 7, 9, 7, 4, 2, 5, 9, 12, 9, 5];       // pentatonic-ish arpeggio, semitones above C4

export function createInterior({ scene, cx, cz, doorSign, curb, height, innerW, innerD, special, collisionBoxes, interactables, nightMaterials }) {
  const group = new THREE.Group();
  group.position.set(cx, curb, cz);
  group.rotation.y = doorSign > 0 ? Math.PI : 0;
  scene.add(group);
  const flip = doorSign > 0 ? -1 : 1;                  // local -> world sign for x and z

  const materials = new Map();
  const mat = (hex, { rough = 0.85, metal = 0, emissive = null, ei = 0, opacity = 1 } = {}) => {
    if (emissive === null) { emissive = hex; ei = 0.24; }          // faint self-lighting: rooms are lit by emissive lamps only
    const key = `${hex}|${rough}|${metal}|${emissive}|${ei}|${opacity}`;
    if (!materials.has(key)) {
      materials.set(key, new THREE.MeshStandardMaterial({
        color: hex, roughness: rough, metalness: metal, emissive, emissiveIntensity: ei,
        transparent: opacity < 1, opacity
      }));
    }
    return materials.get(key);
  };
  const box = (w, h, d, x, y, z, material, { ry = 0, cast = false, shape = unit } = {}) => {
    const mesh = new THREE.Mesh(shape, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y + h / 2, z);
    mesh.rotation.y = ry;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const round = (r, h, x, y, z, material) => box(r * 2, h, r * 2, x, y, z, material, { shape: cylinder });
  const toWorld = (lx, lz) => new THREE.Vector3(cx + flip * lx, curb, cz + flip * lz);
  const yawOf = (angle) => angle + (doorSign > 0 ? Math.PI : 0);
  // an obstacle for the player / NPCs / cars (axis aligned, local centre + size)
  const solid = (lx, lz, w, d) => {
    const c = toWorld(lx, lz);
    collisionBoxes.push({ minX: c.x - w / 2, maxX: c.x + w / 2, minZ: c.z - d / 2, maxZ: c.z + d / 2 });
  };
  const interact = (def) => {
    const position = toWorld(def.x, def.z);
    const item = { ...def, position, radius: def.radius ?? 1.7, building: special.id, cooldown: 0, on: false, yaw: def.angle !== undefined ? yawOf(def.angle) : 0 };
    interactables.push(item);
    return item;
  };

  const lamp = new THREE.MeshStandardMaterial({ color: 0xfff1d0, emissive: 0xffe2a8, emissiveIntensity: 1.2 });
  const lampBase = { day: 0.9, night: 2.1 };
  const tvScreens = [];
  const jukeboxes = [];
  const state = { lightsOn: true, lampIntensity: 1.2 };

  // ---------- reusable furniture ----------
  const wood = mat(0x6b4c33);
  const darkWood = mat(0x3d2a1d);
  const metal = mat(0xb9c3cc, { metal: 0.8, rough: 0.35 });
  const white = mat(0xe9edf2);
  const cloth = (hex) => mat(hex, { rough: 1 });

  const chair = (x, z, angle, color = 0x3b5b8a, id = 'chair') => {
    const m = cloth(color);
    box(0.52, 0.09, 0.52, x, 0.44, z, m, { cast: true });
    const back = box(0.52, 0.55, 0.08, x - Math.sin(angle) * 0.25, 0.53, z - Math.cos(angle) * 0.25, m, { ry: angle });
    void back;
    for (const [dx, dz] of [[-0.21, -0.21], [0.21, -0.21], [-0.21, 0.21], [0.21, 0.21]]) box(0.05, 0.44, 0.05, x + dx, 0, z + dz, darkWood);
    return interact({ id, kind: 'sit', label: 'SIT DOWN', x, z, angle, radius: 1.3, drop: 0.38 });
  };
  const stool = (x, z, angle, color = 0xc0392b) => {
    round(0.22, 0.08, x, 0.62, z, cloth(color));
    round(0.04, 0.62, x, 0, z, metal);
    round(0.18, 0.04, x, 0, z, metal);
    return interact({ id: 'stool', kind: 'sit', label: 'SIT ON STOOL', x, z, angle, radius: 1.2, drop: 0.5 });
  };
  const sofa = (x, z, angle, length, color = 0x7a3b4e) => {
    const m = cloth(color);
    const along = Math.abs(Math.sin(angle)) > 0.5;     // faces +-x => long side runs along z
    const w = along ? 1.0 : length;
    const d = along ? length : 1.0;
    box(w, 0.45, d, x, 0, z, m, { cast: true });
    if (along) {
      box(0.28, 0.55, d, x - Math.sign(Math.sin(angle)) * 0.42, 0.45, z, m);
      box(1.0, 0.7, 0.24, x, 0, z - length / 2 + 0.12, m);
      box(1.0, 0.7, 0.24, x, 0, z + length / 2 - 0.12, m);
    } else {
      box(w, 0.55, 0.28, x, 0.45, z - Math.sign(Math.cos(angle)) * 0.42, m);
      box(0.24, 0.7, 1.0, x - length / 2 + 0.12, 0, z, m);
      box(0.24, 0.7, 1.0, x + length / 2 - 0.12, 0, z, m);
    }
    solid(x, z, w, d);
    return interact({ id: 'sofa', kind: 'sit', label: 'SIT ON SOFA', x, z, angle, radius: 1.9, drop: 0.42 });
  };
  const table = (x, z, w, d, color = wood) => {
    box(w, 0.07, d, x, 0.72, z, color, { cast: true });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.07, 0.72, 0.07, x + sx * (w / 2 - 0.1), 0, z + sz * (d / 2 - 0.1), darkWood);
    solid(x, z, w, d);
  };
  const counter = (x, z, w, d, top = 0x2f3a46, body = 0x4a5565) => {
    box(w, 1.0, d, x, 0, z, mat(body), { cast: true });
    box(w + 0.1, 0.08, d + 0.1, x, 1.0, z, mat(top, { rough: 0.4, metal: 0.2 }));
    solid(x, z, w, d);
  };
  const register = (x, z, angle = 0) => {
    box(0.4, 0.2, 0.34, x, 1.08, z, mat(0x20262c), { ry: angle });
    box(0.3, 0.16, 0.04, x, 1.3, z + 0.1, mat(0x7fe7ff, { emissive: 0x4fd0ff, ei: 1.0 }), { ry: angle });
  };
  const shelf = (x, z, w, d, colors, height = 1.8) => {
    const frame = mat(0x56606b);
    const alongX = w >= d;
    const length = alongX ? w : d;
    // open frame: back panel, end boards and four shelves; products stand on the boards on both faces
    if (alongX) {
      box(w, height, 0.05, x, 0, z, frame, { cast: true });
      box(0.06, height, d, x - w / 2 + 0.03, 0, z, frame);
      box(0.06, height, d, x + w / 2 - 0.03, 0, z, frame);
    } else {
      box(0.05, height, d, x, 0, z, frame, { cast: true });
      box(w, height, 0.06, x, 0, z - d / 2 + 0.03, frame);
      box(w, height, 0.06, x, 0, z + d / 2 - 0.03, frame);
    }
    const rows = 4;
    const count = Math.floor(length / 0.34);
    for (let r = 0; r < rows; r++) {
      const y = 0.2 + r * ((height - 0.3) / rows);
      if (alongX) box(w, 0.04, d, x, y, z, frame); else box(w, 0.04, d, x, y, z, frame);
      for (let i = 0; i < count; i++) {
        const t = -length / 2 + 0.22 + i * ((length - 0.3) / count);
        for (const side of [-1, 1]) {
          const color = colors[(i + r * 3 + (side > 0 ? 2 : 0)) % colors.length];
          const offset = side * (alongX ? d : w) * 0.22;
          if (alongX) box(0.24, 0.28, d * 0.36, x + t, y + 0.04, z + offset, mat(color, { rough: 0.7 }));
          else box(w * 0.36, 0.28, 0.24, x + offset, y + 0.04, z + t, mat(color, { rough: 0.7 }));
        }
      }
    }
    solid(x, z, w, d);
  };
  const fridge = (x, z, w, angle, label = 'GRAB A DRINK', glow = true) => {
    box(w, 2.1, 0.75, x, 0, z, mat(0xdfe5ea, { metal: 0.5, rough: 0.3 }), { cast: true });
    if (glow) box(w - 0.2, 1.7, 0.04, x, 0.2, z - 0.4, mat(0x9fe8ff, { emissive: 0x5fd8ff, ei: 0.9, opacity: 0.85 }));
    box(0.05, 0.5, 0.05, x + w / 2 - 0.15, 0.9, z - 0.42, metal);
    solid(x, z, w, 0.75);
    return interact({ id: 'fridge', kind: 'drink', label, x, z: z - 1.0, angle, radius: 1.7 });
  };
  const tv = (x, z, ry, w = 1.5) => {
    box(w + 0.1, 0.95, 0.08, x, 0.8, z, mat(0x111418), { ry });
    // the screen sits on the front face: local +z of the TV points at the viewers
    const screen = box(w, 0.85, 0.02, x + Math.sin(ry) * 0.05, 0.85, z + Math.cos(ry) * 0.05, new THREE.MeshStandardMaterial({ color: 0x050607, emissive: 0x2a6fff, emissiveIntensity: 0 }), { ry });
    tvScreens.push(screen);
    return screen;
  };
  const plant = (x, z) => {
    round(0.2, 0.35, x, 0, z, mat(0x8b5a3c));
    box(0.5, 0.7, 0.5, x, 0.35, z, mat(0x2f7d4d, { rough: 1 }), { shape: new THREE.IcosahedronGeometry(0.5, 0) });
  };
  const rug = (x, z, w, d, color) => box(w, 0.02, d, x, 0.012, z, cloth(color));
  const bed = (x, z, color, angle = 0) => {
    box(2.1, 0.45, 2.9, x, 0, z, mat(0x5a4636), { cast: true });
    box(1.95, 0.2, 2.75, x, 0.45, z, white);
    box(1.95, 0.12, 1.7, x, 0.62, z - 0.5, cloth(color));          // blanket towards the foot of the bed (door side)
    box(1.4, 0.14, 0.5, x, 0.62, z + 1.0, white);                  // pillow at the head (back wall side)
    box(2.2, 1.0, 0.12, x, 0, z + 1.5, mat(0x5a4636));
    solid(x, z, 2.1, 2.9);
    void angle;
  };

  // ---------- floor, ceiling lights, light switch ----------
  const floorColor = { 'harbor-mart': 0xcfd6dc, 'blue-house': 0x9b7653, clinic: 0xe3ece9, 'gun-shop': 0x6a5f55, diner: 0xd8d0c0, pawnshop: 0x6e5a48 }[special.id] ?? 0x888888;
  box(innerW, 0.02, innerD, 0, 0, 0, mat(floorColor, { rough: 0.6 }));
  if (special.id === 'diner') {                                    // checkerboard
    for (let i = -6; i <= 6; i++) for (let j = -5; j <= 5; j++) if ((i + j) % 2 === 0) box(1, 0.022, 1, i, 0, j, mat(0x2b2b30, { rough: 0.5 }));
  }
  for (const [x, z] of [[-3.4, -2.2], [3.4, -2.2], [-3.4, 2.2], [3.4, 2.2]]) box(1.5, 0.05, 0.5, x, height - 0.36, z, lamp);
  interact({ id: 'switch', kind: 'lights', label: 'LIGHT SWITCH', x: -1.9, z: -4.7, radius: 1.1 });
  box(0.12, 0.2, 0.04, -1.9, 1.3, -5.15, mat(0xf2f2f2));

  // ---------- room layouts ----------
  switch (special.id) {
    case 'harbor-mart': {
      const colors = [0xe74c3c, 0xf1c40f, 0x2ecc71, 0x3498db, 0xecf0f1, 0xe67e22, 0x9b59b6];
      counter(-4.6, -3.3, 3.8, 0.9, 0x2b4a43, 0x3b6b61);
      register(-5.3, -3.3);
      interact({ id: 'counter', kind: 'shop', label: `OPEN ${special.name}`, x: -4.6, z: -2.3, radius: 1.9 });
      for (const z of [0.2, 2.5]) { shelf(-2.6, z, 4.2, 0.6, colors); shelf(2.6, z, 4.2, 0.6, colors); }
      fridge(-3.6, 4.8, 2.4, Math.PI, 'GRAB A DRINK');
      fridge(0, 4.8, 2.4, Math.PI, 'GRAB A DRINK');
      fridge(3.6, 4.8, 2.4, Math.PI, 'GRAB A DRINK');
      shelf(6.3, -2.0, 0.6, 3.0, colors, 1.5);
      break;
    }
    case 'blue-house': {
      rug(-2.4, -1.2, 3.4, 2.8, 0x2f4a78);
      bed(-4.6, 3.5, 0x4a76c2);
      interact({ id: 'bed', kind: 'sleep', label: 'SLEEP IN BED', x: -2.9, z: 3.2, radius: 1.9 });
      sofa(3.7, 0.0, Math.PI / 2, 3.0);
      table(6.35, 0, 0.7, 2.0, darkWood);
      tv(6.25, 0, -Math.PI / 2, 1.6);
      interact({ id: 'tv', kind: 'tv', label: 'TURN TV ON / OFF', x: 5.2, z: 0, radius: 1.9 });
      table(-2.7, -1.7, 1.5, 0.9);
      chair(-2.7, -0.7, Math.PI, 0xb9772e);
      chair(-2.7, -2.7, 0, 0xb9772e);
      for (const x of [2.0, 3.3, 4.6]) { box(1.2, 0.95, 0.7, x, 0, 4.85, mat(0xe8e2d4)); solid(x, 4.85, 1.2, 0.7); }
      fridge(6.0, 4.7, 1.0, Math.PI);
      plant(-6.2, -4.3);
      plant(6.2, -4.3);
      break;
    }
    case 'clinic': {
      counter(-4.2, -3.4, 4.2, 0.9, 0xf2f5f7, 0x6fb7a8);
      register(-4.8, -3.4);
      interact({ id: 'counter', kind: 'shop', label: `OPEN ${special.name}`, x: -4.2, z: -2.4, radius: 1.9 });
      for (const z of [-0.2, 1.1, 2.4]) chair(-6.1, z, Math.PI / 2, 0x4f9d8f);
      box(2.0, 0.55, 1.0, 4.6, 0, 3.7, white, { cast: true });
      box(2.0, 0.12, 1.0, 4.6, 0.55, 3.7, mat(0x6fb7a8));
      box(0.5, 0.1, 0.8, 5.35, 0.67, 3.7, white);
      solid(4.6, 3.7, 2.0, 1.0);
      interact({ id: 'bed', kind: 'heal', label: 'GET TREATMENT', x: 4.6, z: 2.6, radius: 1.9 });
      box(1.0, 1.9, 0.5, 0.5, 0, 4.95, white, { cast: true });
      box(0.5, 0.5, 0.04, 0.5, 1.1, 4.68, mat(0x38d977, { emissive: 0x20c060, ei: 1.0 }));
      solid(0.5, 4.95, 1.0, 0.5);
      interact({ id: 'cabinet', kind: 'drink', label: 'TAKE SUPPLIES', x: 0.5, z: 4.2, angle: Math.PI, radius: 1.6 });
      plant(6.2, -4.3);
      plant(-6.2, 4.4);
      break;
    }
    case 'gun-shop': {
      counter(0, -2.7, 5.6, 0.9, 0x2d2d33, 0x6b5340);
      register(-1.8, -2.7);
      interact({ id: 'counter', kind: 'shop', label: `OPEN ${special.name}`, x: 0, z: -1.7, radius: 2.0 });
      for (let i = -3; i <= 3; i++) {
        box(0.12, 0.12, 0.9, i * 1.6, 1.2 + (Math.abs(i) % 2) * 0.35, 5.05, mat(0x111214));
        box(0.08, 0.5, 0.08, i * 1.6, 1.0 + (Math.abs(i) % 2) * 0.35, 5.0, mat(0x111214));
      }
      box(13, 0.1, 0.1, 0, 2.2, 5.1, mat(0xffb347, { emissive: 0xffb347, ei: 1.2 }));
      for (const x of [-4, 4]) {
        box(1.8, 1.0, 0.8, x, 0, 0.8, mat(0x4a5560), { cast: true });
        box(1.7, 0.4, 0.7, x, 1.0, 0.8, mat(0x8fe3ff, { opacity: 0.35, emissive: 0x4fd0ff, ei: 0.4 }));
        solid(x, 0.8, 1.8, 0.8);
      }
      stool(-5.6, -3.9, Math.PI / 2, 0x3b2f27);
      break;
    }
    case 'diner': {
      counter(-1.2, 0.9, 7.2, 0.9, 0xd9d2c2, 0xb4352f);
      interact({ id: 'counter', kind: 'shop', label: `OPEN ${special.name}`, x: 3.1, z: -0.4, radius: 1.9 });
      for (const x of [-4, -2.7, -1.4, -0.1, 1.2]) stool(x, -0.4, 0);
      box(7.4, 0.15, 0.5, -1.2, 1.9, 4.9, mat(0xc9c2b4));
      for (let i = 0; i < 6; i++) box(0.4, 0.5, 0.3, -4.2 + i * 1.5, 2.05, 4.85, mat([0xe74c3c, 0xf1c40f, 0x3498db][i % 3]));
      box(7.0, 0.9, 0.9, -1.2, 0, 3.3, mat(0x7a7f86, { metal: 0.6 }), { cast: true });
      solid(-1.2, 3.3, 7.0, 0.9);
      for (const z of [-3.0, 3.2]) {
        table(-5.6, z, 1.0, 1.6, mat(0xe0d9c8));
        box(0.55, 0.7, 1.6, -4.55, 0, z, cloth(0xb4352f), { cast: true });
        box(0.55, 0.7, 1.6, -6.65, 0, z, cloth(0xb4352f), { cast: true });
        interact({ id: 'booth', kind: 'sit', label: 'SIT IN BOOTH', x: -4.7, z, angle: -Math.PI / 2, radius: 1.6, drop: 0.4 });
        interact({ id: 'booth', kind: 'sit', label: 'SIT IN BOOTH', x: -6.5, z, angle: Math.PI / 2, radius: 1.6, drop: 0.4 });
      }
      box(1.0, 1.7, 0.8, 6.2, 0, -2.6, mat(0x7a2236), { cast: true });
      const top = box(0.9, 0.5, 0.7, 6.2, 1.4, -2.6, mat(0xffd36a, { emissive: 0xffc04a, ei: 1.2 }));
      jukeboxes.push(top);
      solid(6.2, -2.6, 1.0, 0.8);
      interact({ id: 'jukebox', kind: 'jukebox', label: 'JUKEBOX', x: 5.2, z: -2.6, radius: 1.7 });
      break;
    }
    case 'pawnshop': {
      counter(0, 2.0, 5.4, 0.9, 0x3b2f27, 0x5a4636);
      box(5.4, 0.9, 0.05, 0, 1.08, 1.6, mat(0x9fb7c9, { opacity: 0.35, emissive: 0x6fa0c0, ei: 0.3 }));
      register(1.6, 2.1, Math.PI);
      interact({ id: 'counter', kind: 'shop', label: `OPEN ${special.name}`, x: 0, z: 0.9, radius: 2.0 });
      const junk = [0x8e6f4a, 0x3d6b7a, 0xb04a3a, 0x5a5f6a, 0xc9a24a];
      shelf(-6.3, -1.5, 0.6, 4.6, junk, 1.9);
      shelf(6.3, -1.5, 0.6, 4.6, junk, 1.9);
      shelf(0, 4.9, 9.0, 0.5, junk, 2.0);
      chair(-4.2, -3.8, Math.PI / 4, 0x6b3b2a, 'armchair');
      box(0.12, 1.1, 0.34, 3.6, 0.45, -4.6, mat(0xb8793a, { rough: 0.5 }), { ry: 0.3 });
      box(0.5, 0.55, 0.32, 3.6, 0.2, -4.55, mat(0xb8793a, { rough: 0.5 }), { ry: 0.3 });
      tv(3.0, -4.9, 0, 1.0);
      interact({ id: 'tv', kind: 'tv', label: 'TURN TV ON / OFF', x: 3.0, z: -3.9, radius: 1.8 });
      break;
    }
    default: break;
  }

  const setLights = (on) => { state.lightsOn = on; };
  let jukeboxClock = 0;
  let melodyStep = 0;
  let tvClock = 0;
  const jukeboxItem = () => interactables.find((i) => i.building === special.id && i.kind === 'jukebox');
  const update = (dt, night, near, playerNear) => {
    // ceiling lamps follow the switch and the time of day
    const target = state.lightsOn ? THREE.MathUtils.lerp(lampBase.day, lampBase.night, night) : 0.04;
    lamp.emissiveIntensity += (target - lamp.emissiveIntensity) * Math.min(1, dt * 10);
    group.visible = near;
    if (!near) return;
    tvClock += dt;
    for (const item of interactables) {
      if (item.building !== special.id) continue;
      if (item.cooldown > 0) item.cooldown = Math.max(0, item.cooldown - dt);
    }
    const tvItem = interactables.find((i) => i.building === special.id && i.kind === 'tv');
    const tvOn = Boolean(tvItem?.on);
    tvScreens.forEach((screen) => {
      const hue = (tvClock * 0.35 + 0.58) % 1;
      screen.material.emissive.setHSL(hue, 0.7, 0.5);
      const flicker = tvOn ? 1.1 + Math.sin(tvClock * 17) * 0.12 + Math.sin(tvClock * 5.3) * 0.2 : 0;
      screen.material.emissiveIntensity += (flicker - screen.material.emissiveIntensity) * Math.min(1, dt * 14);
    });
    const juke = jukeboxItem();
    if (juke?.on && playerNear) {
      jukeboxClock -= dt;
      if (jukeboxClock <= 0) {
        jukeboxClock = 0.34;
        const semitone = MELODY[melodyStep % MELODY.length];
        sfx.tone({ freq: 261.6 * Math.pow(2, semitone / 12), dur: 0.5, type: 'triangle', gain: 0.05, attack: 0.01 });
        if (melodyStep % 4 === 0) sfx.tone({ freq: 98, dur: 0.6, type: 'sine', gain: 0.07 });
        melodyStep++;
      }
    }
    jukeboxes.forEach((top) => { top.material.emissiveIntensity = juke?.on ? 1.2 + Math.sin(tvClock * 6) * 0.5 : 0.35; });
  };
  void nightMaterials;
  return { group, setLights, update, state };
}
