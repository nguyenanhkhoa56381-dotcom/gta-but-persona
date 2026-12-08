import * as THREE from 'three';

// Cheap stand-ins for dynamic lights. Every real light is evaluated for every pixel of every lit material, and
// adding/removing one forces a shader recompile, so the city (24 headlights, 9 street lamps, muzzle flashes,
// explosions) used 37 of them. These objects keep the same `intensity` API but are plain additive meshes.

const beamTexture = (() => {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const c = canvas.getContext('2d');
  // vertical: bright at the lamp, fading with distance; horizontal: soft edges
  const vertical = c.createLinearGradient(0, 0, 0, 128);
  vertical.addColorStop(0, 'rgba(255,255,255,1)');
  vertical.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  vertical.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = vertical;
  c.fillRect(0, 0, 64, 128);
  c.globalCompositeOperation = 'destination-in';
  const horizontal = c.createLinearGradient(0, 0, 64, 0);
  horizontal.addColorStop(0, 'rgba(0,0,0,0)');
  horizontal.addColorStop(0.5, 'rgba(0,0,0,1)');
  horizontal.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = horizontal;
  c.fillRect(0, 0, 64, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
})();

// a strip of light lying on the road in front of the car (+Z is forward in the car's local space)
const beamGeometry = new THREE.PlaneGeometry(2.1, 13);
beamGeometry.rotateX(-Math.PI / 2);
beamGeometry.translate(0, 0, 6.5);

export function createHeadBeam(x, z, strength = 36) {
  const material = new THREE.MeshBasicMaterial({
    map: beamTexture, color: 0xffe3a6, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending, fog: true
  });
  const mesh = new THREE.Mesh(beamGeometry, material);
  mesh.position.set(x, 0.09, z);
  mesh.visible = false;
  mesh.renderOrder = 2;
  let value = 0;
  Object.defineProperty(mesh, 'intensity', {
    get() { return value; },
    set(next) {
      value = next;
      const opacity = Math.min(1, Math.max(0, next / strength)) * 0.62;
      material.opacity = opacity;
      mesh.visible = opacity > 0.015;
    }
  });
  return mesh;
}

const flashGeometry = new THREE.SphereGeometry(0.18, 8, 6);
export function createMuzzleFlash() {
  const material = new THREE.MeshBasicMaterial({
    color: 0xffb45a, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending
  });
  const mesh = new THREE.Mesh(flashGeometry, material);
  mesh.visible = false;
  let value = 0;
  Object.defineProperty(mesh, 'intensity', {
    get() { return value; },
    set(next) {
      value = next;
      const level = Math.min(1, Math.max(0, next / 6));
      material.opacity = level;
      mesh.visible = level > 0.02;
      mesh.scale.setScalar(0.55 + level * 1.1);
    }
  });
  return mesh;
}

// Explosions keep their `light.intensity` bookkeeping; the glow itself comes from the additive fireball / ring meshes.
export function createBlastLight() {
  const object = new THREE.Object3D();
  object.intensity = 0;
  return object;
}
