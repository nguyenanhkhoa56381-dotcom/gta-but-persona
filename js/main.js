import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { createWorld } from './world.js?v=6';
import { Player } from './player.js?v=4';
import { SkillSystem } from './skills.js?v=3';
import { VehicleSystem } from './vehicles.js?v=5';
import { NPCSystem } from './npc.js?v=8';
import { sfx } from './audio.js?v=2';

const canvas = document.querySelector('#game-canvas');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101a2b);
scene.fog = new THREE.FogExp2(0x101a2b, 0.0038);
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 650);
const isCoarsePointer = matchMedia('(pointer: coarse)').matches;
// Bloom is by far the most expensive effect, so only HIGH uses it; MEDIUM keeps real-time shadows without post-processing.
const qualityPresets = {
  low: { pixelRatio: 1.25, shadows: false, shadowMapSize: 512, shadowRange: 40, anisotropy: 1, bloom: false, bloomStrength: 0, simulationRadius: 70, drawRadius: 85, npcCap: 18, vehicleCap: 12, ragdollCap: 6, particleCap: 40, projectileCap: 12 },
  medium: { pixelRatio: 1.5, shadows: true, shadowMapSize: 1024, shadowRange: 46, anisotropy: 4, bloom: false, bloomStrength: 0, simulationRadius: 100, drawRadius: 140, npcCap: 34, vehicleCap: 20, ragdollCap: 14, particleCap: 90, projectileCap: 24 },
  high: { pixelRatio: 2, shadows: true, shadowMapSize: 2048, shadowRange: 62, anisotropy: 8, bloom: true, bloomStrength: 0.62, simulationRadius: 140, drawRadius: 190, npcCap: 60, vehicleCap: 34, ragdollCap: 30, particleCap: 180, projectileCap: 40 }
};
const qualityOrder = ['low', 'medium', 'high'];
const POPULATION = { pedestrians: 180 };     // total pedestrians in the city (cars are placed in VehicleSystem.spawnCityCars)
let graphicsQuality = isCoarsePointer || Math.min(innerWidth, innerHeight) < 700 ? 'low' : 'high';
let qualitySettings = qualityPresets[graphicsQuality];
// Adaptive resolution: the render scale follows the measured frame time so slow GPUs (phones) stay smooth.
const perf = { ema: 16.7, timer: 4, scale: 1, enabled: !new URLSearchParams(location.search).has('fixed') };
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isCoarsePointer, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, qualitySettings.pixelRatio, isCoarsePointer ? 1 : Infinity));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = qualitySettings.shadows;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.2;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.62, 0.55, 0.82);
composer.addPass(bloom);

const world = createWorld(scene);
const player = new Player(scene, camera, world);
const propExplosionQueue = [];
const vehicles = new VehicleSystem(scene, world, {
  shake: () => { player.cameraShake = Math.max(player.cameraShake, 0.55); },
  message: showMessage
});
const npcs = new NPCSystem(scene, () => player.position, world);
vehicles.setNPCSystem(npcs);
const skills = new SkillSystem(scene, player, vehicles, npcs, {
  slowTime: (duration) => { slowMotion = Math.max(slowMotion, duration); },
  crime: (level, source = 'player') => npcs.raiseWanted(level, source),
  shake: () => { player.cameraShake = 0.55; },
  cameraPull: () => { player.cameraPullTimer = 3.2; },
  message: showMessage
});
world.setExplosionHandler((origin, source) => propExplosionQueue.push({ origin, source }));

const input = Object.create(null);
let slowMotion = 0;
let elapsed = 0;
let messageTimer = 0;
let previousTime = performance.now();
let interactCooldown = 0;
let wastedActive = false;
let wastedTimer = 0;
let money = 200;
let phoneOpen = false;
let taxiTarget = null;
let taxiTimer = 0;
const taxiFare = 75;
const phonePhotos = [];
let activeRobbery = null;
let robberyTimer = 0;
let minimapTimer = 0;
let activeShop = null;
let selectedShopItem = 0;
let weaponUnlocked = false;
let weaponAmmo = 0;
let playerShotCooldown = 0;
let foodBuffTimer = 0;
const playerTracers = [];
let lookPointer = null;
let lastLookPoint = null;
const ui = {
  stars: document.querySelector('#wanted-stars'),
  wantedTimer: document.querySelector('#wanted-timer'),
  spFill: document.querySelector('#sp-fill'),
  spValue: document.querySelector('#sp-value'),
  hpValue: document.querySelector('#hp-value'),
  hpFill: document.querySelector('#hp-fill'),
  money: document.querySelector('#money-value'),
  chaosValue: document.querySelector('#chaos-value'),
  prompt: document.querySelector('#carjack-prompt'),
  shopPrompt: document.querySelector('#shop-prompt'),
  shopPromptLabel: document.querySelector('#shop-prompt-label'),
  shopScreen: document.querySelector('#shop-screen'),
  shopTitle: document.querySelector('#shop-title'),
  shopKind: document.querySelector('#shop-kind'),
  shopItems: document.querySelector('#shop-items'),
  shopBuy: document.querySelector('#shop-buy'),
  shopRob: document.querySelector('#shop-rob'),
  shopClose: document.querySelector('#shop-close'),
  weaponStatus: document.querySelector('#weapon-status'),
  ammoValue: document.querySelector('#ammo-value'),
  ammoFill: document.querySelector('#ammo-fill'),
  worldTime: document.querySelector('#world-time'),
  wasted: document.querySelector('#wasted-screen'),
  wastedRestart: document.querySelector('#wasted-restart'),
  wastedCash: document.querySelector('#wasted-cash'),
  phoneScreen: document.querySelector('#phone-screen'),
  phoneOpen: document.querySelector('#phone-open'),
  phoneClose: document.querySelector('#phone-close'),
  phoneBack: document.querySelector('#phone-back'),
  phoneTitle: document.querySelector('#phone-title'),
  phoneApps: {
    home: document.querySelector('#phone-home'),
    map: document.querySelector('#phone-map-app'),
    store: document.querySelector('#phone-store-app'),
    taxi: document.querySelector('#phone-taxi-app'),
    camera: document.querySelector('#phone-camera-app')
  },
  phoneBalance: document.querySelector('#phone-balance'),
  phoneStoreItems: document.querySelector('#phone-store-items'),
  phoneTaxiDestination: document.querySelector('#phone-taxi-destination'),
  phoneTaxiCall: document.querySelector('#phone-taxi-call'),
  phoneTaxiStatus: document.querySelector('#phone-taxi-status'),
  phoneCameraCapture: document.querySelector('#phone-camera-capture'),
  phoneGallery: document.querySelector('#phone-gallery'),
  phoneNotice: document.querySelector('#phone-notice'),
  robPrompt: document.querySelector('#rob-prompt'),
  robPromptLabel: document.querySelector('#rob-prompt-label'),
  usePrompt: document.querySelector('#use-prompt'),
  usePromptLabel: document.querySelector('#use-prompt-label'),
  fade: document.querySelector('#fade-overlay'),
  robberyProgress: document.querySelector('#robbery-progress'),
  robberyLabel: document.querySelector('#robbery-label'),
  robberyValue: document.querySelector('#robbery-value'),
  robberyFill: document.querySelector('#robbery-fill'),
  vehicleStatus: document.querySelector('#vehicle-status'),
  vehicleHpValue: document.querySelector('#vehicle-hp-value'),
  vehicleHpPercent: document.querySelector('#vehicle-hp-percent'),
  vehicleHpFill: document.querySelector('#vehicle-hp-fill'),
  personaStatus: document.querySelector('#persona-status'),
  personaHpValue: document.querySelector('#persona-hp-value'),
  personaHpFill: document.querySelector('#persona-hp-fill'),
  message: document.querySelector('#message'),
  loading: document.querySelector('#loading'),
  loadingStatus: document.querySelector('#loading-status'),
  minimap: document.querySelector('#minimap'),
  qualityButtons: [...document.querySelectorAll('.quality-switcher [data-quality]')],
  cooldowns: [1, 2].map((n) => document.querySelector(`#cooldown-${n}`))
};

function applyRenderScale() {
  const ratio = Math.min(devicePixelRatio || 1, qualitySettings.pixelRatio, isCoarsePointer ? 1 : Infinity) * perf.scale;
  renderer.setPixelRatio(ratio);
  composer.setPixelRatio?.(ratio);
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  bloom.setSize(Math.max(1, innerWidth / 2), Math.max(1, innerHeight / 2));
}

function applyGraphicsQuality(level) {
  const preset = qualityPresets[level];
  if (!preset) throw new RangeError(`Unknown graphics quality: ${level}`);
  graphicsQuality = level;
  qualitySettings = preset;
  perf.scale = 1;
  perf.timer = 3;
  renderer.shadowMap.enabled = preset.shadows;
  renderer.shadowMap.type = level === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  renderer.shadowMap.needsUpdate = true;
  bloom.strength = preset.bloomStrength;
  bloom.radius = 0.5;
  bloom.threshold = 0.85;
  applyRenderScale();
  world.setQuality(preset);
  npcs.setQuality(preset);
  vehicles.setQuality(preset);
  skills.setQuality(preset);
  for (const button of ui.qualityButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.quality === level));
  }
}

// Called once per frame with the raw frame time in ms. Lowers the render scale (then the quality tier) when the GPU
// cannot keep up, and slowly raises it again when there is headroom.
function adaptPerformance(rawMs, rawDelta) {
  if (!perf.enabled || document.hidden) return;
  perf.ema += (Math.min(rawMs, 100) - perf.ema) * 0.06;
  perf.timer -= rawDelta;
  if (perf.timer > 0) return;
  perf.timer = 1.4;
  if (perf.ema > 25) {
    if (perf.scale > 0.62) {
      perf.scale = Math.max(0.62, perf.scale - 0.14);
      applyRenderScale();
    } else if (graphicsQuality !== 'low') {
      applyGraphicsQuality(qualityOrder[qualityOrder.indexOf(graphicsQuality) - 1]);
    }
  } else if (perf.ema < 15 && perf.scale < 1) {
    perf.scale = Math.min(1, perf.scale + 0.07);
    applyRenderScale();
  }
}

for (const button of ui.qualityButtons) {
  button.addEventListener('click', () => applyGraphicsQuality(button.dataset.quality));
}
applyGraphicsQuality(graphicsQuality);

function showMessage(text) {
  setText(ui.message, text);
  messageTimer = 2.4;
}

function showPhoneApp(app) {
  const titles = { home: 'PORT PHONE', map: 'GPS / LIVE MAP', store: 'ONLINE STORE', taxi: 'PORT CAB', camera: 'CAMERA' };
  if (!ui.phoneApps[app]) throw new RangeError(`Unknown phone app: ${app}`);
  for (const [name, element] of Object.entries(ui.phoneApps)) element.classList.toggle('hidden', name !== app);
  ui.phoneTitle.textContent = titles[app];
  ui.phoneBack.classList.toggle('hidden', app === 'home');
  ui.phoneNotice.textContent = '';
  if (app === 'store') renderOnlineStore();
  if (app === 'taxi') renderTaxiDestinations();
  if (app === 'camera') renderPhoneGallery();
}

function togglePhone(open = !phoneOpen) {
  if (open && (player.isDead || activeShop || matchMedia('(pointer: coarse) and (orientation: portrait)').matches)) return;
  const wasOpen = phoneOpen;
  phoneOpen = open;
  ui.phoneScreen.classList.toggle('hidden', !open);
  if (!open) {
    if (wasOpen) ui.phoneOpen.focus();
    return;
  }
  showPhoneApp('home');
  for (const key of Object.keys(input)) input[key] = false;
  input.analogActive = false;
  input.analogX = 0;
  input.analogY = 0;
  joystickSprint = false;
  joystickPointer = null;
  joystickKnob.style.transform = 'translate(-50%, -50%)';
  document.exitPointerLock?.();
  ui.phoneClose.focus();
}

function handlePlayerDeath() {
  skills.dismissPersona(true);
  if (vehicles.activeVehicle) vehicles.exit(player);
  if (wastedActive) return;
  money = Math.floor(money * 0.8);
  setText(ui.money, `$${money.toLocaleString()}`);
  setText(ui.phoneBalance, `$${money.toLocaleString()}`);
  setText(ui.wastedCash, `CASH RETAINED · $${money.toLocaleString()} (80%)`);
  togglePhone(false);
  taxiTarget = null;
  taxiTimer = 0;
  ui.phoneTaxiCall.disabled = false;
  if (activeRobbery) activeRobbery.active = false;
  activeRobbery = null;
  activeShop = null;
  ui.shopScreen.classList.add('hidden');
  robberyTimer = 0;
  wastedActive = true;
  wastedTimer = 3.1;
  for (const key of Object.keys(input)) input[key] = false;
  player.cameraShake = 1;
  slowMotion = 2.8;
  messageTimer = 0;
  joystickPointer = null;
  lookPointer = null;
  lastLookPoint = null;
  joystickKnob.style.transform = 'translate(-50%, -50%)';
  document.querySelector('#game').classList.add('wasted');
  ui.wasted.classList.add('visible');
  document.exitPointerLock?.();
  sfx.noise({ dur: 0.75, type: 'lowpass', freq: 190, freqEnd: 38, q: 0.8, gain: 0.65 });
}

function resetGame() {
  vehicles.reset(player);
  npcs.reset(POPULATION.pedestrians);
  skills.reset();
  world.reset();
  propExplosionQueue.length = 0;
  player.reset();
  for (const key of Object.keys(input)) input[key] = false;
  weaponUnlocked = false;
  weaponAmmo = 0;
  playerShotCooldown = 0;
  foodBuffTimer = 0;
  for (const tracer of playerTracers) {
    scene.remove(tracer.mesh);
    tracer.mesh.geometry.dispose();
    tracer.mesh.material.dispose();
  }
  playerTracers.length = 0;
  activeRobbery = null;
  activeShop = null;
  robberyTimer = 0;
  interactCooldown = 0;
  wastedTimer = 0;
  wastedActive = false;
  slowMotion = 0;
  messageTimer = 0;
  scene.background.set(0x101a2b);
  scene.fog.color.set(0x101a2b);
  ui.message.textContent = '';
  ui.robberyProgress.classList.add('hidden');
  ui.shopScreen.classList.add('hidden');
  ui.wasted.classList.remove('visible');
  phoneOpen = false;
  ui.phoneScreen.classList.add('hidden');
  taxiTarget = null;
  taxiTimer = 0;
  ui.phoneTaxiCall.disabled = false;
  document.querySelector('#game').classList.remove('wasted');
}

player.onDeath = handlePlayerDeath;
ui.wastedRestart.addEventListener('click', resetGame);

function nearestRobbery(maxDistance = 4.5) {
  let nearest = null;
  let distance = maxDistance;
  for (const location of world.robberies) {
    const current = player.position.distanceTo(location.position);
    if (current < distance) {
      nearest = location;
      distance = current;
    }
  }
  return nearest;
}

function nearestShop(maxDistance = 5.2) {
  let nearest = null;
  let distance = maxDistance;
  for (const location of world.robberies) {
    if (!location.shop) continue;
    const current = player.position.distanceTo(location.position);
    if (current < distance) {
      nearest = location;
      distance = current;
    }
  }
  return nearest;
}

function renderShop() {
  if (!activeShop) return;
  ui.shopTitle.textContent = activeShop.name;
  ui.shopKind.textContent = `${activeShop.kind} · CASH $${money.toLocaleString()}`;
  ui.shopItems.replaceChildren();
  activeShop.items.forEach((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `shop-item${index === selectedShopItem ? ' selected' : ''}`;
    const description = document.createElement('span');
    description.textContent = item.label;
    const detail = document.createElement('small');
    detail.textContent = item.detail;
    description.append(detail);
    const cost = document.createElement('b');
    cost.textContent = `$${item.cost}`;
    button.append(description, cost);
    button.addEventListener('click', () => {
      selectedShopItem = index;
      renderShop();
    });
    ui.shopItems.append(button);
  });
  const selected = activeShop.items[selectedShopItem];
  ui.shopBuy.textContent = selected ? `BUY SELECTED · $${selected.cost}` : 'NO ITEMS';
}

function openShop(shop = nearestShop()) {
  if (!shop || player.isDead || player.isDriving || activeRobbery) return false;
  for (const key of Object.keys(input)) input[key] = false;
  activeShop = shop;
  selectedShopItem = 0;
  renderShop();
  ui.shopScreen.classList.remove('hidden');
  document.exitPointerLock?.();
  vehicles.activateAudio();
  return true;
}

function closeShop() {
  activeShop = null;
  ui.shopScreen.classList.add('hidden');
}

function healFromPurchase(amount) {
  if (skills.persona && skills.persona.hp < skills.persona.maxHp) {
    skills.persona.hp = Math.min(skills.persona.maxHp, skills.persona.hp + amount);
    return 'PERSONA RESTORED';
  }
  player.hp = Math.min(player.maxHp, player.hp + amount);
  player.health = player.hp;
  return 'HEALTH RESTORED';
}

function purchaseItem(item) {
  if (!item) return false;
  if (money < item.cost) {
    showMessage('NOT ENOUGH CASH');
    sfx.deny();
    return false;
  }
  if (item.id === 'ammo' && !weaponUnlocked) {
    showMessage('BUY A PISTOL FIRST');
    sfx.deny();
    return false;
  }
  money -= item.cost;
  setText(ui.phoneBalance, `$${money.toLocaleString()}`);
  let message = `${item.label} PURCHASED`;
  switch (item.id) {
    case 'firstaid':
      message = healFromPurchase(40);
      break;
    case 'medkit':
      message = healFromPurchase(65);
      break;
    case 'trauma':
      player.hp = player.maxHp;
      player.health = player.maxHp;
      message = 'FULL MEDICAL RESTORATION';
      break;
    case 'pistol':
      weaponUnlocked = true;
      weaponAmmo += 48;
      message = 'PISTOL UNLOCKED — LMB / FIRE TO SHOOT';
      break;
    case 'ammo':
      weaponAmmo += 36;
      message = 'AMMO REFILLED';
      break;
    case 'meal':
      player.hp = Math.min(player.maxHp, player.hp + 25);
      player.health = player.hp;
      player.speedMultiplier = 1.24;
      player.staminaRegenMultiplier = 2.1;
      player.healthRegenRate = 0.45;
      foodBuffTimer = 40;
      message = 'MEAL BOOST — SPEED / STAMINA / REGEN';
      break;
    case 'coffee':
      player.speedMultiplier = 1.14;
      player.staminaRegenMultiplier = 2.4;
      foodBuffTimer = 24;
      message = 'CAFFEINE BOOST ACTIVE';
      break;
    case 'utility':
      player.hp = Math.min(player.maxHp, player.hp + 30);
      player.health = player.hp;
      skills.energy = Math.min(100, skills.energy + 15);
      message = 'UTILITY KIT USED';
      break;
    default:
      money += item.cost;
      throw new Error(`Unknown shop item: ${item.id}`);
  }
  setText(ui.money, `$${money.toLocaleString()}`);
  showMessage(message);
  return true;
}

function buyShopItem() {
  if (!activeShop) return;
  const item = activeShop.items[selectedShopItem];
  if (purchaseItem(item)) renderShop();
}

function renderOnlineStore() {
  const catalog = new Map();
  for (const shop of world.robberies) {
    if (!shop.shop) continue;
    for (const item of shop.items) if (!catalog.has(item.id)) catalog.set(item.id, item);
  }
  ui.phoneStoreItems.replaceChildren();
  for (const item of catalog.values()) {
    const row = document.createElement('div');
    row.className = 'phone-product';
    const info = document.createElement('span');
    info.className = 'phone-product-info';
    info.textContent = item.label;
    const detail = document.createElement('small');
    detail.textContent = item.detail;
    info.append(detail);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `$${item.cost} · BUY`;
    button.addEventListener('click', () => {
      ui.phoneNotice.textContent = purchaseItem(item) ? `${item.label} DELIVERED` : 'ORDER NOT PLACED';
    });
    row.append(info, button);
    ui.phoneStoreItems.append(row);
  }
}

function renderTaxiDestinations() {
  ui.phoneTaxiDestination.replaceChildren();
  for (const [index, destination] of world.robberies.entries()) {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = destination.name;
    ui.phoneTaxiDestination.append(option);
  }
  ui.phoneTaxiCall.disabled = Boolean(taxiTarget);
  ui.phoneTaxiStatus.textContent = taxiTarget
    ? `TAXI DISPATCHED · ${Math.ceil(taxiTimer)}s`
    : 'Choose a destination to request a ride.';
}

function callTaxi() {
  if (player.isDead || player.isDriving || activeRobbery || taxiTarget) {
    ui.phoneTaxiStatus.textContent = player.isDriving
      ? 'EXIT YOUR VEHICLE BEFORE CALLING A CAB.'
      : activeRobbery ? 'TAXI UNAVAILABLE DURING A ROBBERY.' : 'TAXI SERVICE IS UNAVAILABLE.';
    return;
  }
  const destination = world.robberies[Number(ui.phoneTaxiDestination.value)];
  if (!destination) {
    ui.phoneTaxiStatus.textContent = 'NO DESTINATION AVAILABLE.';
    return;
  }
  if (money < taxiFare) {
    ui.phoneTaxiStatus.textContent = 'NOT ENOUGH CASH FOR THE FARE.';
    sfx.deny();
    return;
  }
  money -= taxiFare;
  setText(ui.money, `$${money.toLocaleString()}`);
  setText(ui.phoneBalance, `$${money.toLocaleString()}`);
  taxiTarget = destination;
  taxiTimer = 4;
  ui.phoneTaxiCall.disabled = true;
  ui.phoneTaxiStatus.textContent = `CAB EN ROUTE · ${Math.ceil(taxiTimer)}s`;
  showMessage('PORT CAB DISPATCHED');
}

function completeTaxiRide() {
  if (!taxiTarget) return;
  const arrival = taxiTarget.position.clone().add(new THREE.Vector3(3.5, 0, 3.5));
  world.resolveCircle(arrival, 0.45, new THREE.Vector3());
  player.position.copy(arrival);
  player.position.y = 0;
  player.velocity.set(0, 0, 0);
  player.knockbackVelocity.set(0, 0, 0);
  player.verticalVelocity = 0;
  taxiTarget = null;
  taxiTimer = 0;
  ui.phoneTaxiCall.disabled = false;
  ui.phoneTaxiStatus.textContent = 'Choose a destination to request a ride.';
  togglePhone(false);
  showMessage('CAB ARRIVED AT YOUR DESTINATION');
}

function renderPhoneGallery() {
  ui.phoneGallery.replaceChildren();
  for (const photo of phonePhotos) {
    const link = document.createElement('a');
    link.href = photo.url;
    link.download = photo.filename;
    link.setAttribute('aria-label', `Download ${photo.filename}`);
    const image = document.createElement('img');
    image.src = photo.url;
    image.alt = `Photo captured ${photo.capturedAt}`;
    link.append(image);
    ui.phoneGallery.append(link);
  }
}

function takePhonePhoto() {
  if (player.isDead) return;
  if (qualitySettings.bloom) composer.render();
  else renderer.render(scene, camera);
  renderer.domElement.toBlob((blob) => {
    if (!blob) {
      ui.phoneNotice.textContent = 'CAMERA COULD NOT SAVE THIS PHOTO.';
      showMessage('CAMERA CAPTURE FAILED');
      return;
    }
    const filename = `port-island-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    const photo = { filename, url: URL.createObjectURL(blob), capturedAt: new Date().toLocaleTimeString() };
    phonePhotos.unshift(photo);
    while (phonePhotos.length > 6) URL.revokeObjectURL(phonePhotos.pop().url);
    renderPhoneGallery();
    ui.phoneNotice.textContent = 'PHOTO SAVED TO YOUR GALLERY.';
    showMessage('PHOTO SAVED TO PHONE GALLERY');
  }, 'image/png');
}

function beginRobbery(location = nearestRobbery()) {
  if (activeRobbery || player.isDead || player.isDriving) return false;
  if (!location) return false;
  if (location.cooldown > 0) {
    showMessage(`${location.name} — ALARM RESET IN ${Math.ceil(location.cooldown)}s`);
    return false;
  }
  activeRobbery = location;
  robberyTimer = location.duration;
  location.active = true;
  npcs.raiseWanted(1, 'player');
  npcs.panicAt(location.position, 16, 8, 0);
  showMessage(`ALARM TRIGGERED — ROBBING ${location.name}`);
  return true;
}

function spawnPlayerTracer(start, end) {
  const geometry = new THREE.BufferGeometry().setFromPoints([start, end]);
  const material = new THREE.LineBasicMaterial({ color: 0xffdf8a, transparent: true, opacity: 0.9 });
  const mesh = new THREE.Line(geometry, material);
  scene.add(mesh);
  playerTracers.push({ mesh, age: 0, duration: 0.11 });
}

function fireWeapon() {
  if (!weaponUnlocked || weaponAmmo <= 0 || playerShotCooldown > 0 || player.isDead || activeShop) return false;
  playerShotCooldown = 0.22;
  weaponAmmo--;
  player.playPose('fire', 0.6);
  const origin = player.position.clone().add(new THREE.Vector3(0, 1.25, 0));
  const direction = camera.getWorldDirection(new THREE.Vector3()).normalize();
  const range = 85;
  let nearest = null;
  let nearestDistance = range;
  const consider = (entity, point, radius, type) => {
    const offset = point.clone().sub(origin);
    const along = offset.dot(direction);
    if (along <= 0 || along >= nearestDistance) return;
    const closest = origin.clone().addScaledVector(direction, along);
    if (closest.distanceTo(point) > radius) return;
    nearest = { entity, point, type };
    nearestDistance = along;
  };
  for (const npc of npcs.pedestrians) {
    if (!npc.isDead) consider(npc, npc.position.clone().add(new THREE.Vector3(0, 1, 0)), 0.55, 'npc');
  }
  for (const vehicle of [...vehicles.cars, ...npcs.police]) {
    if (!vehicle.destroyed && !vehicle.isDestroyed && !vehicle.disabled) {
      consider(vehicle, vehicle.group.position.clone().add(new THREE.Vector3(0, 0.85, 0)), 1.25, 'vehicle');
    }
  }
  for (const prop of world.destructibles) {
    if (!prop.destroyed) consider(prop, prop.position.clone().add(new THREE.Vector3(0, 0.9, 0)), 0.85, 'prop');
  }
  const end = origin.clone().addScaledVector(direction, nearest ? nearestDistance : range);
  const blocked = world.hasLineOfSight(origin, nearest ? nearest.point : end) === false;
  if (nearest && !blocked) {
    if (nearest.type === 'npc') {
      const impulse = direction.clone().multiplyScalar(5);
      impulse.y = 1.4;
      npcs.applyDamageToNPC(nearest.entity, 38, impulse, { source: 'player' });
    } else if (nearest.type === 'vehicle') {
      vehicles.damageVehicle(nearest.entity, 24, nearest.point, 'player');
    } else {
      world.damageProps(nearest.point, 1.2, 100, 10, 'player');
    }
    sfx.bulletHit();
    npcs.raiseWanted(1, 'player');
  }
  spawnPlayerTracer(origin, end);
  sfx.gunshot(0);
  npcs.panicAt(origin, 18, 5, 0);
  showMessage(`FIREARM DISCHARGED · ${weaponAmmo} ROUNDS`);
  return true;
}

let restBusy = false;

function healPlayer(amount) {
  player.health = Math.min(player.maxHp, player.health + amount);
  player.hp = player.health;
}

// Fade to black, run `action` while the screen is dark, fade back in. The player is held still meanwhile.
function fadeSequence(action, holdMs = 900) {
  restBusy = true;
  player.frozen = true;
  for (const key of Object.keys(input)) input[key] = false;
  ui.fade.classList.add('on');
  setTimeout(() => {
    action();
    setTimeout(() => {
      ui.fade.classList.remove('on');
      setTimeout(() => { player.frozen = false; restBusy = false; }, 750);
    }, holdMs);
  }, 800);
}

function useFurniture(item) {
  const result = world.useInteractable(item);
  const click = () => sfx.tone({ freq: 760, freqEnd: 520, dur: 0.06, type: 'square', gain: 0.035 });
  switch (result.type) {
    case 'sit':
      if (player.sit(result.seat)) showMessage('PRESS G TO STAND UP');
      break;
    case 'shop': {
      const shop = world.robberies.find((entry) => entry.id === result.shopId);
      if (shop) openShop(shop);
      break;
    }
    case 'toggle':
      click();
      showMessage(result.message);
      break;
    case 'drink':
      healPlayer(result.amount);
      sfx.tone({ freq: 420, freqEnd: 300, dur: 0.18, type: 'sine', gain: 0.05 });
      showMessage(`+${result.amount} HP`);
      break;
    case 'wait':
      sfx.deny();
      showMessage(result.message);
      break;
    case 'sleep':
    case 'heal':
      if (npcs.wantedLevel > 0) {
        sfx.deny();
        showMessage("CAN'T REST WHILE WANTED");
        break;
      }
      fadeSequence(() => {
        if (result.type === 'sleep') world.skipTime(result.hours);
        player.health = player.maxHp;
        player.hp = player.health;
        player.stamina = 100;
        skills.energy = 100;
        if (skills.persona) skills.persona.hp = skills.persona.maxHp;
        showMessage(result.type === 'sleep' ? `RESTED — ${world.timeLabel}` : 'TREATED — FULLY HEALED');
      }, result.type === 'sleep' ? 1100 : 800);
      break;
    default: break;
  }
}

function interact() {
  if (player.isDead || restBusy) return;
  if (player.isSeated) {
    player.stand();
    return;
  }
  if (player.isDriving) {
    vehicles.exit(player);
    showMessage('BACK ON FOOT');
    return;
  }
  const furniture = world.nearestInteractable(player.position);
  if (furniture) {
    useFurniture(furniture);
    return;
  }
  if (openShop()) return;
  if (beginRobbery()) return;
  const car = vehicles.nearest(player.position, 4.2);
  if (car && interactCooldown <= 0) {
    vehicles.enter(car, player, npcs);
    showMessage('VEHICLE ENTERED');
    interactCooldown = 0.7;
  }
}

function toggleVehicle() {
  if (player.isDead) return;
  if (player.isDriving) {
    vehicles.exit(player);
    showMessage('BACK ON FOOT');
    return;
  }
  const car = vehicles.nearest(player.position, 4.2);
  if (car && interactCooldown <= 0) {
    vehicles.enter(car, player, npcs);
    showMessage('VEHICLE ENTERED');
    interactCooldown = 0.7;
  }
}

function setKey(event, down) {
  const key = event.key.toLowerCase();
  if (matchMedia('(pointer: coarse) and (orientation: portrait)').matches) {
    input[key] = false;
    return;
  }
  if (activeShop) {
    if (!down || event.repeat) return;
    if (key === 'escape') closeShop();
    else if (key === 'r') {
      const location = activeShop;
      closeShop();
      beginRobbery(location);
    } else if (key === 'b' || key === 'enter') buyShopItem();
    else if (key === '1' || key === '2') {
      selectedShopItem = Number(key) - 1;
      renderShop();
    }
    return;
  }
  if (phoneOpen) {
    if (down && !event.repeat && (key === 'p' || key === 'escape')) togglePhone(false);
    return;
  }
  if (player.isDead || restBusy) {
    input[key] = false;
    return;
  }
  input[key] = down;
  if (!down || event.repeat) return;
  vehicles.activateAudio();
  if (player.isSeated && ['w', 'a', 's', 'd', ' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
    player.stand();            // any movement key gets you up from the chair
    return;
  }
  if (key === 'g') interact();
  if (key === 'm') showMessage(sfx.toggleMute() ? 'SOUND OFF' : 'SOUND ON');
  if (key === ' ' && !player.isDriving && !player.isSeated) player.jump();
  if (key === 'f') toggleVehicle();
  if (key === 'r') beginRobbery();
  if (key === 'l' && player.isDriving) vehicles.toggleLights();
  if (key === 'p') {
    togglePhone(true);
    return;
  }
  if (['1', 'q'].includes(key)) skills.activate(1);
  if (key === '2') skills.activate(2);
  if (key === 'e') {
    if (activeRobbery) return;
    if (nearestShop()) openShop();
    else if (nearestRobbery()) beginRobbery();
    else skills.activate(2);
  }
  if (key === 'escape' && document.pointerLockElement) document.exitPointerLock();
}
window.addEventListener('keydown', (event) => setKey(event, true));
window.addEventListener('keyup', (event) => setKey(event, false));
window.addEventListener('blur', () => { for (const key of Object.keys(input)) input[key] = false; });
ui.phoneOpen.addEventListener('click', () => togglePhone(true));
ui.phoneClose.addEventListener('click', () => togglePhone(false));
ui.phoneBack.addEventListener('click', () => showPhoneApp('home'));
document.querySelectorAll('[data-phone-app]').forEach((button) => {
  button.addEventListener('click', () => showPhoneApp(button.dataset.phoneApp));
});
ui.phoneTaxiCall.addEventListener('click', callTaxi);
ui.phoneCameraCapture.addEventListener('click', takePhonePhoto);
ui.phoneScreen.addEventListener('click', (event) => {
  if (event.target === ui.phoneScreen) togglePhone(false);
});
ui.shopBuy.addEventListener('click', buyShopItem);
ui.shopRob.addEventListener('click', () => {
  if (!activeShop) return;
  const location = activeShop;
  closeShop();
  beginRobbery(location);
});
ui.shopClose.addEventListener('click', closeShop);
ui.shopScreen.addEventListener('click', (event) => {
  if (event.target === ui.shopScreen) closeShop();
});
canvas.addEventListener('click', () => {
  if (!isCoarsePointer && document.pointerLockElement !== canvas) {
    canvas.requestPointerLock?.()?.catch((error) => console.warn('Pointer lock is unavailable; use mouse drag to look.', error));
  }
  vehicles.activateAudio();
});
window.addEventListener('mousemove', (event) => {
  if (document.pointerLockElement === canvas) player.rotateCamera(event.movementX, event.movementY);
});
window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  applyRenderScale();
});
canvas.addEventListener('pointerdown', (event) => {
  if (event.button === 0 && weaponUnlocked && !isCoarsePointer) fireWeapon();
  if (!isCoarsePointer) return;
  lookPointer = event.pointerId;
  lastLookPoint = { x: event.clientX, y: event.clientY };
  canvas.setPointerCapture(event.pointerId);
  vehicles.activateAudio();
});
canvas.addEventListener('pointermove', (event) => {
  if (event.pointerId !== lookPointer || !lastLookPoint) return;
  player.rotateCamera(event.clientX - lastLookPoint.x, event.clientY - lastLookPoint.y);
  lastLookPoint = { x: event.clientX, y: event.clientY };
});
const stopLooking = (event) => {
  if (event.pointerId === lookPointer) {
    lookPointer = null;
    lastLookPoint = null;
  }
};
canvas.addEventListener('pointerup', stopLooking);
canvas.addEventListener('pointercancel', stopLooking);

const joystick = document.querySelector('#joystick');
const joystickKnob = joystick.querySelector('i');
let joystickPointer = null;
joystick.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  joystickPointer = event.pointerId;
  joystick.setPointerCapture(event.pointerId);
  updateJoystick(event);
});
joystick.addEventListener('pointermove', (event) => {
  if (event.pointerId === joystickPointer) updateJoystick(event);
});
let joystickSprint = false;
const releaseJoystick = (event) => {
  if (event.pointerId !== joystickPointer) return;
  joystickPointer = null;
  for (const key of ['w', 'a', 's', 'd']) input[key] = false;
  input.analogActive = false;
  input.analogX = 0;
  input.analogY = 0;
  if (joystickSprint) input.shift = false;
  joystickSprint = false;
  joystickKnob.style.transform = 'translate(-50%, -50%)';
};
joystick.addEventListener('pointerup', releaseJoystick);
joystick.addEventListener('pointercancel', releaseJoystick);

function updateJoystick(event) {
  const bounds = joystick.getBoundingClientRect();
  const maxRadius = bounds.width * 0.32;
  let dx = event.clientX - (bounds.left + bounds.width / 2);
  let dy = event.clientY - (bounds.top + bounds.height / 2);
  const length = Math.hypot(dx, dy);
  const dirX = length > 0 ? dx / length : 0;     // direction measured before the knob is clamped to the ring
  const dirY = length > 0 ? dy / length : 0;
  if (length > maxRadius) {
    dx *= maxRadius / length;
    dy *= maxRadius / length;
  }
  joystickKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  // analog movement: a gentle push walks, a full push runs (stamina permitting)
  const magnitude = Math.min(1, length / maxRadius);
  const dead = 0.14;
  const scaled = magnitude < dead ? 0 : (magnitude - dead) / (1 - dead);
  input.analogActive = scaled > 0;
  input.analogX = dirX * scaled;
  input.analogY = dirY * scaled;
  const sprint = magnitude > 0.92;
  if (sprint !== joystickSprint) {
    joystickSprint = sprint;
    input.shift = sprint;
  }
  // keep the digital keys in sync for code that still reads WASD (vehicles)
  input.d = dx > maxRadius * 0.22;
  input.a = dx < -maxRadius * 0.22;
  input.s = dy > maxRadius * 0.22;
  input.w = dy < -maxRadius * 0.22;
}

document.querySelectorAll('.touch-actions button').forEach((button) => {
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    const action = button.dataset.action;
    if (action === 'jump') player.jump();
    if (action === 'fire') fireWeapon();
    if (action === 'slash') skills.activate(1);
    if (action === 'persona') skills.activate(2);
    if (action === 'interact') interact();
    if (action === 'phone') togglePhone();
    vehicles.activateAudio();
  });
});

let minimapLayer = null;
const MINIMAP_LAYER_SCALE = 2;       // px per world metre in the cached layer

function buildMinimapLayer() {
  const extent = world.bounds;
  const size = Math.ceil(extent * 2 * MINIMAP_LAYER_SCALE);
  const layer = document.createElement('canvas');
  layer.width = layer.height = size;
  const ctx = layer.getContext('2d');
  ctx.scale(MINIMAP_LAYER_SCALE, MINIMAP_LAYER_SCALE);
  ctx.translate(extent, extent);
  ctx.fillStyle = '#0a1c2c';
  ctx.fillRect(-extent, -extent, extent * 2, extent * 2);
  ctx.fillStyle = '#1a2a2b';
  ctx.fillRect(-extent, -extent, extent * 2, extent * 2);
  ctx.strokeStyle = '#2d3b40';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-extent + 0.6, -extent + 0.6, extent * 2 - 1.2, extent * 2 - 1.2);
  ctx.lineCap = 'butt';
  const reach = world.roadReach;
  for (const x of world.roadXs) {
    ctx.beginPath(); ctx.moveTo(x, -reach); ctx.lineTo(x, reach);
    ctx.strokeStyle = x === 0 ? '#46524f' : '#344040';
    ctx.lineWidth = world.halfRoad(x) * 2;
    ctx.stroke();
  }
  for (const z of world.roadZs) {
    ctx.beginPath(); ctx.moveTo(-reach, z); ctx.lineTo(reach, z);
    ctx.strokeStyle = z === 0 ? '#46524f' : '#344040';
    ctx.lineWidth = world.halfRoad(z) * 2;
    ctx.stroke();
  }
  for (const bounds of (world.mapRects ?? world.buildingBounds)) {
    ctx.fillStyle = bounds.shop ? '#4d6b63' : '#4a5852';
    ctx.fillRect(bounds.minX, bounds.minZ, bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  }
  return layer;
}

function drawMinimap() {
  const ctx = ui.minimap.getContext('2d');
  const size = ui.minimap.width;
  const radius = size / 2;
  const scale = size / 220;
  const heading = player.isDriving && vehicles.activeVehicle
    ? vehicles.activeVehicle.group.rotation.y
    : player.group.rotation.y;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  const px = player.position.x;
  const pz = player.position.z;
  const mapX = (x, z) => radius + ((x - px) * cos - (z - pz) * sin) * scale;
  const mapY = (x, z) => radius - ((x - px) * sin + (z - pz) * cos) * scale;
  minimapLayer ??= buildMinimapLayer();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0a1c2c';
  ctx.fillRect(0, 0, size, size);
  // the cached world layer, drawn with the same rotate / translate / scale as the old per-frame vector drawing
  ctx.setTransform(scale * cos, -scale * sin, -scale * sin, -scale * cos,
    radius - scale * (cos * px - sin * pz), radius + scale * (sin * px + cos * pz));
  ctx.drawImage(minimapLayer, -world.bounds, -world.bounds, world.bounds * 2, world.bounds * 2);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, size, size);
  ctx.clip();
  for (const shop of world.robberies) {
    const x = mapX(shop.position.x, shop.position.z);
    const y = mapY(shop.position.x, shop.position.z);
    if (x < 0 || x > size || y < 0 || y > size) continue;
    ctx.fillStyle = shop.shop ? '#55e9ff' : '#ffc45b';
    ctx.fillRect(x - 2, y - 2, 4, 4);
  }
  ctx.fillStyle = '#ffc45b';
  for (const car of vehicles.cars) {
    if (car.destroyed || car.isDestroyed) continue;
    const x = mapX(car.group.position.x, car.group.position.z);
    const y = mapY(car.group.position.x, car.group.position.z);
    if (x > 0 && x < size && y > 0 && y < size) ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
  }
  ctx.fillStyle = '#ff5364';
  for (const car of npcs.police) {
    if (car.destroyed || car.disabled) continue;
    const x = mapX(car.group.position.x, car.group.position.z);
    const y = mapY(car.group.position.x, car.group.position.z);
    if (x > 0 && x < size && y > 0 && y < size) ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
  }
  for (const ped of npcs.pedestrians) {
    if (ped.isDead || ped.position.distanceToSquared(player.position) > 85 * 85) continue;
    const x = mapX(ped.position.x, ped.position.z);
    const y = mapY(ped.position.x, ped.position.z);
    if (x < 0 || x > size || y < 0 || y > size) continue;
    ctx.fillStyle = ped.isAttackingPlayer || ped.officer ? '#ff6572' : '#c1d2b4';
    ctx.fillRect(x - 1, y - 1, 2, 2);
  }
  ctx.fillStyle = '#54eaff';
  ctx.beginPath();
  ctx.moveTo(radius, radius - 7);
  ctx.lineTo(radius - 4, radius + 4);
  ctx.lineTo(radius, radius + 2);
  ctx.lineTo(radius + 4, radius + 4);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// DOM writes are cached: touching textContent / style / classList every frame forces style recalculation on phones.
const hudCache = new WeakMap();
function hudSet(el, key, value, apply) {
  let entry = hudCache.get(el);
  if (!entry) { entry = Object.create(null); hudCache.set(el, entry); }
  if (entry[key] === value) return;
  entry[key] = value;
  apply(value);
}
const setText = (el, value) => hudSet(el, 'text', String(value), (v) => { el.textContent = v; });
const setWidth = (el, percent) => hudSet(el, 'width', `${Math.round(percent * 10) / 10}%`, (v) => { el.style.width = v; });
const setHidden = (el, hidden) => hudSet(el, 'hidden', Boolean(hidden), (v) => el.classList.toggle('hidden', v));
const setFlag = (el, name, on) => hudSet(el, `flag:${name}`, Boolean(on), (v) => el.classList.toggle(name, v));
const slowTintColor = new THREE.Color(0x17143b);
let slowTint = 0;

function frame(now) {
  requestAnimationFrame(frame);
  if (player.hp <= 0 && !player.isDead) {
    player.hp = 0;
    player.health = 0;
    player.isDead = true;
    player.onDeath?.();
  }
  const rawMs = now - previousTime;
  const rawDelta = Math.min(rawMs / 1000, 0.05);
  previousTime = now;
  adaptPerformance(rawMs, rawDelta);
  const dt = rawDelta * (slowMotion > 0 ? 0.22 : 1);
  elapsed += dt;
  playerShotCooldown = Math.max(0, playerShotCooldown - rawDelta);
  if (foodBuffTimer > 0) {
    foodBuffTimer = Math.max(0, foodBuffTimer - rawDelta);
    if (!player.isDead && player.healthRegenRate > 0) {
      player.hp = Math.min(player.maxHp, player.hp + player.healthRegenRate * rawDelta);
      player.health = player.hp;
    }
    if (foodBuffTimer === 0) {
      player.speedMultiplier = 1;
      player.staminaRegenMultiplier = 1;
      player.healthRegenRate = 0;
      showMessage('MEAL BOOST ENDED');
    }
  }
  interactCooldown = Math.max(0, interactCooldown - rawDelta);
  if (slowMotion > 0) slowMotion = Math.max(0, slowMotion - rawDelta);
  slowTint += ((slowMotion > 0 ? 0.55 : 0) - slowTint) * (1 - Math.exp(-(slowMotion > 0 ? 3 : 1.6) * rawDelta));
  if (taxiTarget) {
    taxiTimer = Math.max(0, taxiTimer - rawDelta);
    ui.phoneTaxiStatus.textContent = `CAB EN ROUTE · ${Math.ceil(taxiTimer)}s`;
    if (taxiTimer === 0) completeTaxiRide();
  }
  vehicles.update(dt, input, player);
  player.update(dt, input, vehicles);
  vehicles.resolvePlayerCollision(player);
  npcs.update(dt, player.position, player);
  skills.update(dt, rawDelta);
  world.update(dt, elapsed, player.position);
  if (slowTint > 0.004) {
    scene.fog.color.lerp(slowTintColor, slowTint);
    scene.background.lerp(slowTintColor, slowTint * 0.6);
  }
  let processedPropExplosions = 0;
  while (propExplosionQueue.length && processedPropExplosions < world.destructibles.length) {
    const queuedExplosion = propExplosionQueue.shift();
    vehicles.detonateProp(queuedExplosion.origin, queuedExplosion.source);
    processedPropExplosions++;
  }
  vehicles.setNightFactor(world.nightFactor);
  for (let i = playerTracers.length - 1; i >= 0; i--) {
    const tracer = playerTracers[i];
    tracer.age += rawDelta;
    tracer.mesh.material.opacity = Math.max(0, 0.9 * (1 - tracer.age / tracer.duration));
    if (tracer.age >= tracer.duration) {
      scene.remove(tracer.mesh);
      tracer.mesh.geometry.dispose();
      tracer.mesh.material.dispose();
      playerTracers.splice(i, 1);
    }
  }
  if (wastedActive) {
    wastedTimer = Math.max(0, wastedTimer - rawDelta);
    if (wastedTimer === 0) resetGame();
  }
  for (const location of world.robberies) location.cooldown = Math.max(0, location.cooldown - rawDelta);
  if (activeRobbery) {
    robberyTimer = Math.max(0, robberyTimer - rawDelta);
    const progress = 1 - robberyTimer / activeRobbery.duration;
    setHidden(ui.robberyProgress, false);
    setText(ui.robberyLabel, `LOOTING ${activeRobbery.name}`);
    setText(ui.robberyValue, `${Math.floor(progress * 100)}%`);
    setWidth(ui.robberyFill, progress * 100);
    if (robberyTimer === 0) {
      money += activeRobbery.reward;
      activeRobbery.cooldown = 75;
      activeRobbery.active = false;
      showMessage(`+$${activeRobbery.reward} — ${activeRobbery.name} CLEARED`);
      activeRobbery = null;
    }
  } else {
    setHidden(ui.robberyProgress, true);
  }
  setHidden(ui.prompt, !vehicles.nearest(player.position, 4.2) || player.isDriving);
  const shopTarget = nearestShop();
  setHidden(ui.shopPrompt, !shopTarget || player.isDriving || Boolean(activeShop));
  if (shopTarget) setText(ui.shopPromptLabel, ` OPEN ${shopTarget.name}`);
  const robberyTarget = nearestRobbery();
  setHidden(ui.robPrompt, !robberyTarget || robberyTarget.cooldown > 0 || player.isDriving || Boolean(activeRobbery));
  if (robberyTarget) setText(ui.robPromptLabel, ` ROB ${robberyTarget.name}`);
  const furnitureTarget = !player.isDriving && !activeShop && !restBusy ? (player.isSeated ? { label: 'STAND UP' } : world.nearestInteractable(player.position)) : null;
  setHidden(ui.usePrompt, !furnitureTarget);
  if (furnitureTarget) setText(ui.usePromptLabel, ` ${furnitureTarget.label}`);
  setText(ui.spValue, Math.floor(skills.energy));
  setWidth(ui.spFill, skills.energy);
  setText(ui.hpValue, Math.ceil(player.hp));
  setWidth(ui.hpFill, player.hp);
  hudSet(ui.hpFill, 'bg', player.hp <= 25, (low) => {
    ui.hpFill.style.background = low
      ? 'linear-gradient(90deg, #ff263f, #ff7d63)'
      : 'linear-gradient(90deg, #e83d58, #ff9a79)';
  });
  setText(ui.chaosValue, String(npcs.chaosCounter).padStart(2, '0'));
  setText(ui.money, `$${money.toLocaleString()}`);
  setText(ui.phoneBalance, `$${money.toLocaleString()}`);
  setText(ui.worldTime, world.timeLabel);
  setHidden(ui.weaponStatus, !weaponUnlocked);
  setText(ui.ammoValue, weaponUnlocked ? `${weaponAmmo} ROUNDS` : '');
  setWidth(ui.ammoFill, Math.min(100, weaponAmmo / 48 * 100));
  const vehicle = vehicles.activeVehicle || vehicles.nearestDurableVehicle(player.position, 8);
  setHidden(ui.vehicleStatus, !vehicle);
  if (vehicle) {
    const percent = Math.max(0, Math.round(vehicle.hp / vehicle.maxHp * 100));
    setText(ui.vehicleHpValue, `${Math.ceil(vehicle.hp)} / ${vehicle.maxHp}`);
    setText(ui.vehicleHpPercent, `${percent}%`);
    setWidth(ui.vehicleHpFill, percent);
    setFlag(ui.vehicleHpFill, 'medium', percent <= 60 && percent > 30);
    setFlag(ui.vehicleHpFill, 'low', percent <= 30);
  }
  const guardian = skills.persona;
  setHidden(ui.personaStatus, !guardian);
  if (guardian) {
    const percent = guardian.hp / guardian.maxHp * 100;
    setText(ui.personaHpValue, `${Math.ceil(guardian.hp)} / ${guardian.maxHp}`);
    setWidth(ui.personaHpFill, Math.max(0, percent));
  }
  for (let i = 0; i < 2; i++) {
    const left = skills.cooldowns[i];
    setText(ui.cooldowns[i], left > 0 ? `${left.toFixed(1)}s` : 'READY');
    setFlag(ui.cooldowns[i].parentElement, 'cooling', left > 0);
  }
  const wanted = npcs.wantedLevel;
  setHidden(ui.wantedTimer, wanted === 0);
  setText(ui.wantedTimer, wanted > 0 ? `ESCAPE ${Math.ceil(npcs.wantedTimer)}s` : '');
  hudSet(ui.stars, 'stars', wanted, (value) => {
    ui.stars.innerHTML = Array.from({ length: 5 }, (_, i) => `<span class="${i < value ? 'active' : ''}">${i < value ? '★' : '☆'}</span>`).join(' ');
  });
  if (messageTimer > 0) messageTimer -= rawDelta;
  else setText(ui.message, '');
  minimapTimer -= rawDelta;
  if (minimapTimer <= 0) {
    drawMinimap();
    minimapTimer = 0.1;
  }
  if (qualitySettings.bloom) composer.render();
  else renderer.render(scene, camera);
}



async function start() {
  ui.loadingStatus.textContent = 'LOADING MAKOTO YUKI...';
  vehicles.spawnCityCars();
  npcs.spawnPedestrians(POPULATION.pedestrians);
  requestAnimationFrame(frame);
  setTimeout(() => ui.loading.classList.add('done'), 900);
  player.loadModel('./assets/models/makoto_yuki.fbx').then(() => {
    ui.loadingStatus.textContent = 'WELCOME TO PORT ISLAND';
  }).catch((error) => {
    console.warn('Makoto FBX could not be loaded; using the procedural character.', error);
    ui.loadingStatus.textContent = 'PROCEDURAL CHARACTER READY';
  });
  showMessage('PORT ISLAND — STAY SHARP, MAKOTO');
}

start().catch((error) => {
  console.error(error);
  const box = document.querySelector('#error');
  box.textContent = `Unable to start the game: ${error.message}. Run this project with a local web server (for example, VS Code Live Server).`;
  box.classList.remove('hidden');
});
