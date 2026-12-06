import * as THREE from 'three';
import { GLOBE_RADIUS, latLonToVec3 } from '../utils/geo';

interface TileEntry {
  key: string;
  z: number;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  loaded: boolean;
  lastUsed: number;
}

const MAX_CACHED_TILES = 110;
const TILE_SEGMENTS = 8;

function vec3ToLatLon(v: THREE.Vector3): { lat: number; lon: number } {
  const r = v.length();
  if (r < 1e-6) return { lat: 0, lon: 0 };
  const lat = 90 - (Math.acos(THREE.MathUtils.clamp(v.y / r, -1, 1)) * 180) / Math.PI;
  // Inverse of latLonToVec3:
  // x = -r * sinPhi * cos(theta), z = r * sinPhi * sin(theta), theta = (lon + 180) * deg2rad
  const theta = Math.atan2(v.z, -v.x); // -pi..pi
  let lon = (theta * 180) / Math.PI - 180;
  if (lon < -180) lon += 360;
  if (lon > 180) lon -= 360;
  return { lat, lon };
}

function latLonToTile(lat: number, lon: number, z: number): { x: number; y: number } {
  const n = 1 << z;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: ((x % n) + n) % n,
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

function mercatorYToLat(yFrac: number): number {
  const n = Math.PI - 2 * Math.PI * yFrac;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/**
 * Build a spherical mesh patch whose vertices follow the exact Web Mercator inverse
 * projection so roads, lakes, and labels align to the meter with GPS coordinates.
 */
function buildTileGeometry(z: number, tx: number, ty: number, radius: number): THREE.BufferGeometry {
  const n = 1 << z;
  const lonLeft = (tx / n) * 360 - 180;
  const lonRight = ((tx + 1) / n) * 360 - 180;

  const cols = TILE_SEGMENTS + 1;
  const vertCount = cols * cols;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  const v3 = new THREE.Vector3();
  let ptr = 0;
  let uvPtr = 0;

  for (let iy = 0; iy <= TILE_SEGMENTS; iy++) {
    const v = iy / TILE_SEGMENTS; // 0 = bottom of image, 1 = top of image
    const yFrac = (ty + (1 - v)) / n;
    const lat = mercatorYToLat(yFrac);

    for (let ix = 0; ix <= TILE_SEGMENTS; ix++) {
      const u = ix / TILE_SEGMENTS;
      const lon = lonLeft + u * (lonRight - lonLeft);

      latLonToVec3(lat, lon, radius, v3);
      positions[ptr++] = v3.x;
      positions[ptr++] = v3.y;
      positions[ptr++] = v3.z;

      uvs[uvPtr++] = u;
      uvs[uvPtr++] = v;
    }
  }

  for (let iy = 0; iy < TILE_SEGMENTS; iy++) {
    for (let ix = 0; ix < TILE_SEGMENTS; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export class MapTileOverlay {
  public readonly group: THREE.Group;
  private readonly cache = new Map<string, TileEntry>();
  private readonly loader: THREE.TextureLoader;
  private frameCounter = 0;
  private lastCenterKey = '';

  constructor() {
    this.group = new THREE.Group();
    this.loader = new THREE.TextureLoader();
    this.loader.setCrossOrigin('anonymous');
  }

  /**
   * Update visible detail map tiles based on camera position and altitude.
   * Returns current blend opacity (0..1) so caller can gently dim low-res vector coastlines.
   */
  public update(cameraPos: THREE.Vector3, enabled: boolean, fovDeg: number = 42): number {
    const altitude = cameraPos.length() - GLOBE_RADIUS;
    if (!enabled || altitude > 26) {
      this.group.visible = false;
      return 0;
    }

    // Smooth fade in from altitude 26 -> 10
    const opacity = THREE.MathUtils.clamp((26 - altitude) / 14, 0, 0.94);
    this.group.visible = opacity > 0.01;
    if (!this.group.visible) return 0;

    const { lat, lon } = vec3ToLatLon(cameraPos);
    const tanHalfFov = Math.tan(((fovDeg * 0.5) * Math.PI) / 180);
    const vertDeg = ((2 * altitude * tanHalfFov) / GLOBE_RADIUS) * (180 / Math.PI);
    const cosLat = Math.max(0.18, Math.cos((lat * Math.PI) / 180));

    // Pick zoom level so ~3-4 tiles span the viewport height
    const rawZ = Math.log2((360 * cosLat) / Math.max(0.005, vertDeg * 0.36));
    const z = Math.max(5, Math.min(15, Math.round(rawZ)));
    const center = latLonToTile(lat, lon, z);
    const centerKey = `${z}/${center.x}/${center.y}`;

    this.frameCounter++;
    const needed = new Set<string>();
    const n = 1 << z;
    const radiusTiles = 2; // 5x5 grid around viewport center

    for (let dy = -radiusTiles; dy <= radiusTiles; dy++) {
      const ty = center.y + dy;
      if (ty < 0 || ty >= n) continue;
      for (let dx = -radiusTiles; dx <= radiusTiles; dx++) {
        const tx = ((center.x + dx) % n + n) % n;
        const key = `${z}/${tx}/${ty}`;
        needed.add(key);

        let entry = this.cache.get(key);
        if (!entry && centerKey !== this.lastCenterKey) {
          entry = this.createTile(z, tx, ty, key);
          this.cache.set(key, entry);
          this.group.add(entry.mesh);
        }
        if (entry) {
          entry.lastUsed = this.frameCounter;
        }
      }
    }

    if (centerKey !== this.lastCenterKey) {
      this.lastCenterKey = centerKey;
      this.evictOldTiles();
    }

    // Check if most target-zoom tiles are loaded; keep fallback zoom visible until ready
    let loadedTargetCount = 0;
    for (const key of needed) {
      const e = this.cache.get(key);
      if (e?.loaded) loadedTargetCount++;
    }
    const targetMostlyReady = loadedTargetCount >= Math.max(1, needed.size * 0.75);

    for (const entry of this.cache.values()) {
      const isTarget = needed.has(entry.key);
      if (isTarget) {
        entry.mesh.visible = entry.loaded;
        entry.material.opacity = opacity;
        entry.mesh.renderOrder = 2;
      } else if (!targetMostlyReady && Math.abs(entry.z - z) <= 2 && entry.loaded) {
        // Keep nearby-zoom tiles as seamless fallback while new zoom loads
        entry.mesh.visible = true;
        entry.material.opacity = opacity * 0.92;
        entry.mesh.renderOrder = 1;
      } else {
        entry.mesh.visible = false;
      }
    }

    return opacity;
  }

  private createTile(z: number, tx: number, ty: number, key: string): TileEntry {
    // Slightly higher radius for higher zoom so higher-res tiles sit cleanly on top of fallbacks
    const tileRadius = GLOBE_RADIUS + 0.004 + (z - 4) * 0.0005;
    const geo = buildTileGeometry(z, tx, ty, tileRadius);
    const material = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.visible = false;

    const entry: TileEntry = {
      key,
      z,
      mesh,
      material,
      loaded: false,
      lastUsed: this.frameCounter,
    };

    const url = `/api/tiles/${z}/${tx}/${ty}@2x.png`;

    this.loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = 4;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        material.map = tex;
        material.needsUpdate = true;
        entry.loaded = true;
      },
      undefined,
      () => {
        // Silently ignore individual tile load failures
      }
    );

    return entry;
  }

  private evictOldTiles(): void {
    if (this.cache.size <= MAX_CACHED_TILES) return;
    const sorted = Array.from(this.cache.values()).sort((a, b) => a.lastUsed - b.lastUsed);
    const toRemove = sorted.length - MAX_CACHED_TILES;
    for (let i = 0; i < toRemove; i++) {
      const entry = sorted[i];
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      entry.material.map?.dispose();
      entry.material.dispose();
      this.cache.delete(entry.key);
    }
  }

  public dispose(): void {
    for (const entry of this.cache.values()) {
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      entry.material.map?.dispose();
      entry.material.dispose();
    }
    this.cache.clear();
  }
}
