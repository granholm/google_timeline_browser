import * as THREE from 'three';
import { MODE_COLORS, TimelineDataset } from '../data/timelineData';
import { GLOBE_RADIUS, latLonToVec3 } from '../utils/geo';

export class TravelPathLayer {
  public readonly lines: THREE.LineSegments;
  private readonly material: THREE.ShaderMaterial;
  private readonly segEndTimes: Float64Array;
  private readonly totalSegments: number;
  private readonly baseTs: number;

  constructor(dataset: TimelineDataset) {
    this.baseTs = dataset.meta.baseTimestamp;

    // Count connected segments (where segStarts[i] === 0)
    let segCount = 0;
    for (let i = 1; i < dataset.count; i++) {
      if (dataset.segStarts[i] === 0) segCount++;
    }
    this.totalSegments = segCount;

    const positions = new Float32Array(segCount * 6);
    const times = new Float32Array(segCount * 2);
    const colors = new Float32Array(segCount * 6);
    const segEndTimes = new Float64Array(segCount);

    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const r = GLOBE_RADIUS + 0.035;

    let s = 0;
    for (let i = 1; i < dataset.count; i++) {
      if (dataset.segStarts[i] !== 0) continue;

      latLonToVec3(dataset.lats[i - 1], dataset.lons[i - 1], r, v1);
      latLonToVec3(dataset.lats[i], dataset.lons[i], r, v2);

      const p6 = s * 6;
      positions[p6] = v1.x;
      positions[p6 + 1] = v1.y;
      positions[p6 + 2] = v1.z;
      positions[p6 + 3] = v2.x;
      positions[p6 + 4] = v2.y;
      positions[p6 + 5] = v2.z;

      const t1 = dataset.timestamps[i - 1] - this.baseTs;
      const t2 = dataset.timestamps[i] - this.baseTs;
      times[s * 2] = t1;
      times[s * 2 + 1] = t2;
      segEndTimes[s] = dataset.timestamps[i];

      const col = MODE_COLORS[dataset.modes[i]] ?? MODE_COLORS[0];
      colors[p6] = col[0];
      colors[p6 + 1] = col[1];
      colors[p6 + 2] = col[2];
      colors[p6 + 3] = col[0];
      colors[p6 + 4] = col[1];
      colors[p6 + 5] = col[2];

      s++;
    }

    this.segEndTimes = segEndTimes;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aTime', new THREE.BufferAttribute(times, 1));
    geometry.setAttribute('aModeColor', new THREE.BufferAttribute(colors, 3));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uRangeStart: { value: 0 },
        uCurrentTime: { value: 0 },
        uTrailWindow: { value: 0 }, // 0 = full history from uRangeStart
        uColorMode: { value: 0 },   // 0 = recency glow, 1 = transport mode
        uOpacity: { value: 0.9 },
      },
      vertexShader: `
        attribute float aTime;
        attribute vec3 aModeColor;
        uniform float uRangeStart;
        uniform float uCurrentTime;
        uniform float uTrailWindow;
        uniform float uColorMode;
        varying float vAlpha;
        varying vec3 vColor;

        void main() {
          float age = uCurrentTime - aTime;
          if (aTime < uRangeStart || age < 0.0) {
            vAlpha = 0.0;
            vColor = vec3(0.0);
          } else {
            float window = uTrailWindow > 0.0 ? uTrailWindow : max(1.0, uCurrentTime - uRangeStart);
            float normAge = clamp(age / window, 0.0, 1.0);

            if (uTrailWindow > 0.0 && age > uTrailWindow) {
              // Keep faint historical trace or hide cleanly
              vAlpha = 0.0;
            } else {
              // Bright head, smooth exponential fade into history
              vAlpha = mix(1.0, uTrailWindow > 0.0 ? 0.06 : 0.28, pow(normAge, 0.55));
            }

            if (uColorMode < 0.5) {
              // Recency color ramp: hot white-cyan head -> electric cyan -> deep indigo-violet
              vec3 cHead = vec3(0.82, 0.98, 1.0);
              vec3 cMid  = vec3(0.10, 0.72, 1.0);
              vec3 cOld  = vec3(0.32, 0.24, 0.88);
              vColor = normAge < 0.18
                ? mix(cHead, cMid, normAge / 0.18)
                : mix(cMid, cOld, (normAge - 0.18) / 0.82);
            } else {
              // Transport mode color, boosted slightly near the leading head
              vColor = mix(vec3(1.0), aModeColor, smoothstep(0.0, 0.08, normAge));
            }
          }

          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying float vAlpha;
        varying vec3 vColor;

        void main() {
          float a = vAlpha * uOpacity;
          if (a < 0.015) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.lines = new THREE.LineSegments(geometry, this.material);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 6;
  }

  private findSegmentIndex(targetTs: number): number {
    const arr = this.segEndTimes;
    let lo = 0;
    let hi = arr.length - 1;
    if (hi < 0 || targetTs < arr[0]) return -1;
    if (targetTs >= arr[hi]) return hi;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] <= targetTs) lo = mid + 1;
      else hi = mid - 1;
    }
    return hi;
  }

  public update(
    rangeStartTs: number,
    currentTs: number,
    trailWindowSec: number,
    colorMode: 'recency' | 'mode',
    opacity: number
  ): void {
    this.lines.visible = opacity > 0.01 && currentTs >= rangeStartTs;
    if (!this.lines.visible) return;

    const effectiveStartTs =
      trailWindowSec > 0 ? Math.max(rangeStartTs, currentTs - trailWindowSec) : rangeStartTs;

    const startSeg = Math.max(0, this.findSegmentIndex(effectiveStartTs));
    const endSeg = this.findSegmentIndex(currentTs);

    if (endSeg < startSeg || endSeg < 0) {
      this.lines.geometry.setDrawRange(0, 0);
      return;
    }

    // GPU drawRange culls all vertices outside the active time span!
    const firstVertex = startSeg * 2;
    const vertexCount = (endSeg - startSeg + 1) * 2;
    this.lines.geometry.setDrawRange(firstVertex, Math.min(vertexCount, this.totalSegments * 2 - firstVertex));

    this.material.uniforms.uRangeStart.value = rangeStartTs - this.baseTs;
    this.material.uniforms.uCurrentTime.value = currentTs - this.baseTs;
    this.material.uniforms.uTrailWindow.value = trailWindowSec;
    this.material.uniforms.uColorMode.value = colorMode === 'recency' ? 0 : 1;
    this.material.uniforms.uOpacity.value = opacity;
  }

  public dispose(): void {
    this.lines.geometry.dispose();
    this.material.dispose();
  }
}
