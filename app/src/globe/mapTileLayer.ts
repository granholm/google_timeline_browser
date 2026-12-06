import * as THREE from 'three';
import { VectorTile, VectorTileFeature } from '@mapbox/vector-tile';
import * as pbfModule from 'pbf';
import { GLOBE_RADIUS, latLonToVec3 } from '../utils/geo';

interface TileEntry {
  key: string;
  z: number;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  loaded: boolean;
  lastUsed: number;
}

const MAX_CACHED_TILES = 84;
const TILE_SEGMENTS = 8;
const CANVAS_SIZE = 1024;
const DEBOUNCE_MS = 160;
const CACHE_NAME = 'timeline-vtiles-v1';

// Even zoom steps only: vector tiles stay razor-sharp across 2 zoom levels, halving API requests
const VECTOR_ZOOMS = [6, 8, 10, 12, 14] as const;

type PbfConstructor = new (buf: ArrayBuffer | Uint8Array) => unknown;
const PbfCtor = (pbfModule as unknown as { PbfReader: PbfConstructor }).PbfReader;

function vec3ToLatLon(v: THREE.Vector3): { lat: number; lon: number } {
  const r = v.length();
  if (r < 1e-6) return { lat: 0, lon: 0 };
  const lat = 90 - (Math.acos(THREE.MathUtils.clamp(v.y / r, -1, 1)) * 180) / Math.PI;
  const theta = Math.atan2(v.z, -v.x);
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

function pickVectorZoom(rawZ: number): number {
  let best: number = VECTOR_ZOOMS[0];
  for (const vz of VECTOR_ZOOMS) {
    if (rawZ >= vz - 0.5) best = vz;
  }
  return best;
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
    const v = iy / TILE_SEGMENTS;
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

function traceGeometry(
  ctx: CanvasRenderingContext2D,
  geom: ReturnType<VectorTileFeature['loadGeometry']>,
  scale: number,
  closePath: boolean
): void {
  for (const ring of geom) {
    if (ring.length < 2) continue;
    ctx.moveTo(ring[0].x * scale, ring[0].y * scale);
    for (let i = 1; i < ring.length; i++) {
      ctx.lineTo(ring[i].x * scale, ring[i].y * scale);
    }
    if (closePath) ctx.closePath();
  }
}

/**
 * Render a decoded CARTO Protomaps MVT tile into a crisp 1024x1024 dark-mode CanvasTexture.
 */
function renderVectorTileToTexture(buf: ArrayBuffer, z: number): THREE.CanvasTexture {
  const tile = new VectorTile(new PbfCtor(new Uint8Array(buf)) as never);

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_SIZE;
  canvas.height = CANVAS_SIZE;
  const ctx = canvas.getContext('2d')!;

  // 1. Base ocean fill
  ctx.fillStyle = '#050c18';
  ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

  // 2. Earth / land polygons
  const earthLayer = tile.layers.earth;
  if (earthLayer) {
    const scale = CANVAS_SIZE / earthLayer.extent;
    ctx.fillStyle = '#0c1524';
    ctx.beginPath();
    for (let i = 0; i < earthLayer.length; i++) {
      const f = earthLayer.feature(i);
      if (f.type === 3) traceGeometry(ctx, f.loadGeometry(), scale, true);
    }
    ctx.fill();
  }

  // 3. Landuse (parks, forests, nature reserves)
  const landuseLayer = tile.layers.landuse;
  if (landuseLayer) {
    const scale = CANVAS_SIZE / landuseLayer.extent;
    ctx.fillStyle = '#0d1c22';
    ctx.beginPath();
    for (let i = 0; i < landuseLayer.length; i++) {
      const f = landuseLayer.feature(i);
      if (f.type !== 3) continue;
      const kind = String(f.properties.kind ?? '');
      if (
        kind === 'park' ||
        kind === 'forest' ||
        kind === 'wood' ||
        kind === 'nature_reserve' ||
        kind === 'national_park' ||
        kind === 'grass' ||
        kind === 'meadow'
      ) {
        traceGeometry(ctx, f.loadGeometry(), scale, true);
      }
    }
    ctx.fill();
  }

  // 4. Water (lakes, seas, rivers, canals)
  const waterLayer = tile.layers.water;
  if (waterLayer) {
    const scale = CANVAS_SIZE / waterLayer.extent;
    // Water polygons
    ctx.fillStyle = '#050c18';
    ctx.strokeStyle = '#183354';
    ctx.lineWidth = z >= 12 ? 1.2 : 0.9;
    ctx.beginPath();
    for (let i = 0; i < waterLayer.length; i++) {
      const f = waterLayer.feature(i);
      if (f.type === 3) traceGeometry(ctx, f.loadGeometry(), scale, true);
    }
    ctx.fill();
    ctx.stroke();

    // Rivers & canals
    ctx.strokeStyle = '#143052';
    ctx.lineWidth = z >= 12 ? 2.0 : 1.3;
    ctx.beginPath();
    for (let i = 0; i < waterLayer.length; i++) {
      const f = waterLayer.feature(i);
      if (f.type === 2) traceGeometry(ctx, f.loadGeometry(), scale, false);
    }
    ctx.stroke();
  }

  // 5. Buildings (visible at deep zoom)
  const bldgLayer = tile.layers.buildings;
  if (bldgLayer && z >= 12) {
    const scale = CANVAS_SIZE / bldgLayer.extent;
    ctx.fillStyle = '#141f33';
    ctx.beginPath();
    for (let i = 0; i < bldgLayer.length; i++) {
      const f = bldgLayer.feature(i);
      if (f.type === 3) traceGeometry(ctx, f.loadGeometry(), scale, true);
    }
    ctx.fill();
  }

  // 6. Boundaries
  const boundLayer = tile.layers.boundaries;
  if (boundLayer) {
    const scale = CANVAS_SIZE / boundLayer.extent;
    ctx.strokeStyle = 'rgba(71, 118, 168, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < boundLayer.length; i++) {
      const f = boundLayer.feature(i);
      if (f.type === 2) traceGeometry(ctx, f.loadGeometry(), scale, false);
    }
    ctx.stroke();
  }

  // 7. Roads grouped by hierarchy (minor -> major -> highway)
  const roadsLayer = tile.layers.roads;
  if (roadsLayer) {
    const scale = CANVAS_SIZE / roadsLayer.extent;
    const buckets: Record<'minor' | 'major' | 'highway' | 'rail', VectorTileFeature[]> = {
      minor: [],
      major: [],
      highway: [],
      rail: [],
    };

    for (let i = 0; i < roadsLayer.length; i++) {
      const f = roadsLayer.feature(i);
      if (f.type !== 2) continue;
      const kind = String(f.properties.kind ?? '');
      if (kind === 'highway') buckets.highway.push(f);
      else if (kind === 'major_road') buckets.major.push(f);
      else if (kind === 'rail') buckets.rail.push(f);
      else if (kind === 'minor_road' && z >= 10) buckets.minor.push(f);
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawRoadBucket = (feats: VectorTileFeature[], color: string, width: number) => {
      if (feats.length === 0) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const f of feats) traceGeometry(ctx, f.loadGeometry(), scale, false);
      ctx.stroke();
    };

    drawRoadBucket(buckets.rail, 'rgba(55, 78, 108, 0.28)', 0.9);
    drawRoadBucket(buckets.minor, '#142033', z >= 14 ? 1.5 : 0.9);
    drawRoadBucket(buckets.major, '#1d2d44', z >= 12 ? 2.2 : 1.4);
    drawRoadBucket(buckets.highway, '#2b405c', z >= 12 ? 3.2 : 1.9);
  }

  // 8. Place labels (cities, towns, suburbs, villages) with collision avoidance
  const placesLayer = tile.layers.places;
  if (placesLayer) {
    const scale = CANVAS_SIZE / placesLayer.extent;
    const labels: { name: string; x: number; y: number; rank: number; size: number }[] = [];

    for (let i = 0; i < placesLayer.length; i++) {
      const f = placesLayer.feature(i);
      if (f.type !== 1) continue;
      const props = f.properties;
      const name = String(props['name:en'] || props.name || '').trim();
      if (!name) continue;

      const kd = String(props.kind_detail ?? props.kind ?? '');
      const popRank = Number(props.population_rank ?? 0);
      let size = 16;
      if (kd === 'city' || props.capital === 'yes') size = 26;
      else if (kd === 'town') size = 21;
      else if (kd === 'suburb' || kd === 'quarter') size = 18;
      else if (kd === 'village' || kd === 'neighbourhood') size = 16;
      else if (z < 12) continue;

      const pts = f.loadGeometry();
      if (!pts[0]?.[0]) continue;
      const x = pts[0][0].x * scale;
      const y = pts[0][0].y * scale;
      // Keep labels away from tile edges so text doesn't clip across tile seams
      if (x < 48 || x > CANVAS_SIZE - 48 || y < 28 || y > CANVAS_SIZE - 28) continue;

      labels.push({ name, x, y, rank: popRank + (size >= 24 ? 20 : size >= 20 ? 10 : 0), size });
    }

    labels.sort((a, b) => b.rank - a.rank);

    const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const lbl of labels) {
      ctx.font = `${lbl.size >= 24 ? '600' : '500'} ${lbl.size}px Inter, system-ui, sans-serif`;
      const w = ctx.measureText(lbl.name).width + 18;
      const h = lbl.size + 10;
      const box = { x1: lbl.x - w / 2, y1: lbl.y - h / 2, x2: lbl.x + w / 2, y2: lbl.y + h / 2 };

      let overlaps = false;
      for (const b of placed) {
        if (box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;
      placed.push(box);

      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(4, 10, 22, 0.92)';
      ctx.strokeText(lbl.name, lbl.x, lbl.y);
      ctx.fillStyle = lbl.size >= 24 ? '#8da6c2' : '#5e7896';
      ctx.fillText(lbl.name, lbl.x, lbl.y);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

async function fetchVectorTileCached(url: string): Promise<ArrayBuffer | null> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        return await cached.arrayBuffer();
      }
      const res = await fetch(url);
      if (!res.ok) return null;
      await cache.put(url, res.clone());
      return await res.arrayBuffer();
    }
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

export class MapTileOverlay {
  public readonly group: THREE.Group;
  private readonly cache = new Map<string, TileEntry>();
  private frameCounter = 0;
  private lastCommittedKey = '';
  private pendingKey = '';
  private pendingSinceMs = 0;

  constructor() {
    this.group = new THREE.Group();
  }

  /**
   * Update visible detail vector map tiles based on camera position and altitude.
   * Uses even zoom levels, a 3x3 grid, 160 ms debounce, and browser Cache API to minimize API calls.
   */
  public update(
    cameraPos: THREE.Vector3,
    enabled: boolean,
    mapOpacity: number = 0.55,
    fovDeg: number = 42
  ): number {
    const altitude = cameraPos.length() - GLOBE_RADIUS;
    if (!enabled || mapOpacity <= 0.01 || altitude > 26) {
      this.group.visible = false;
      return 0;
    }

    const zoomFade = THREE.MathUtils.clamp((26 - altitude) / 14, 0, 1);
    const opacity = zoomFade * mapOpacity;
    this.group.visible = opacity > 0.01;
    if (!this.group.visible) return 0;

    const { lat, lon } = vec3ToLatLon(cameraPos);
    const tanHalfFov = Math.tan(((fovDeg * 0.5) * Math.PI) / 180);
    const vertDeg = ((2 * altitude * tanHalfFov) / GLOBE_RADIUS) * (180 / Math.PI);
    const cosLat = Math.max(0.18, Math.cos((lat * Math.PI) / 180));

    // Vector tiles are 1024px high-DPI, so ~2 tiles span the viewport crisply
    const rawZ = Math.log2((360 * cosLat) / Math.max(0.005, vertDeg * 0.55));
    const z = pickVectorZoom(rawZ);
    const center = latLonToTile(lat, lon, z);
    const centerKey = `${z}/${center.x}/${center.y}`;

    const now = performance.now();
    if (centerKey !== this.pendingKey) {
      this.pendingKey = centerKey;
      this.pendingSinceMs = now;
    }

    const shouldFetch =
      centerKey !== this.lastCommittedKey &&
      (this.lastCommittedKey === '' || now - this.pendingSinceMs >= DEBOUNCE_MS);

    this.frameCounter++;
    const needed = new Set<string>();
    const n = 1 << z;
    const radiusTiles = 1; // 3x3 grid = max 9 vector tiles

    for (let dy = -radiusTiles; dy <= radiusTiles; dy++) {
      const ty = center.y + dy;
      if (ty < 0 || ty >= n) continue;
      for (let dx = -radiusTiles; dx <= radiusTiles; dx++) {
        const tx = (((center.x + dx) % n) + n) % n;
        const key = `${z}/${tx}/${ty}`;
        needed.add(key);

        let entry = this.cache.get(key);
        if (!entry && shouldFetch) {
          entry = this.createTile(z, tx, ty, key);
          this.cache.set(key, entry);
          this.group.add(entry.mesh);
        }
        if (entry) {
          entry.lastUsed = this.frameCounter;
        }
      }
    }

    if (shouldFetch) {
      this.lastCommittedKey = centerKey;
      this.evictOldTiles();
    }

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
      } else if (!targetMostlyReady && Math.abs(entry.z - z) <= 4 && entry.loaded) {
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

    const url = `/api/vtiles/${z}/${tx}/${ty}.mvt`;

    fetchVectorTileCached(url).then((buf) => {
      if (!buf || !this.cache.has(key)) return;
      try {
        const tex = renderVectorTileToTexture(buf, z);
        material.map = tex;
        material.needsUpdate = true;
        entry.loaded = true;
      } catch {
        // Ignore malformed tile
      }
    });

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
