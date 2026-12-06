import * as THREE from 'three';
import { TimelineDataset } from '../data/timelineData';
import { GLOBE_RADIUS, latLonToVec3 } from '../utils/geo';

/**
 * Ultra-tight, GPU-accelerated spherical heatmap using additive radial point splats.
 * World-space diameter ~0.05 globe units (~1.6 km radius, ~1% of the previous ~117 km grid blur).
 * Runs 100% on the GPU via BufferGeometry + drawRange for 60 FPS scrubbing and playback.
 */
export class SphericalHeatmapLayer {
  public readonly points: THREE.Points;
  private readonly material: THREE.ShaderMaterial;
  private readonly totalPoints: number;

  constructor(dataset: TimelineDataset) {
    this.totalPoints = dataset.count;
    const positions = new Float32Array(dataset.count * 3);
    const v = new THREE.Vector3();
    const r = GLOBE_RADIUS + 0.025;

    for (let i = 0; i < dataset.count; i++) {
      latLonToVec3(dataset.lats[i], dataset.lons[i], r, v);
      positions[i * 3] = v.x;
      positions[i * 3 + 1] = v.y;
      positions[i * 3 + 2] = v.z;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uScale: { value: 1000.0 },
        uWorldDiameter: { value: 0.032 }, // ~1.0 km radius in globe units (1 unit = 63.7 km)
        uOpacity: { value: 0.85 },
        uIntensity: { value: 0.65 },
      },
      vertexShader: `
        uniform float uScale;
        uniform float uWorldDiameter;
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          float dist = max(1.0, -mvPosition.z);
          gl_PointSize = clamp((uWorldDiameter * uScale) / dist, 1.6, 18.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        uniform float uIntensity;
        void main() {
          vec2 uv = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(uv, uv);
          if (r2 > 1.0) discard;

          // Tight Gaussian falloff so overlapping points stack cleanly from blue -> cyan -> gold -> white
          float falloff = exp(-r2 * 5.2);
          float energy = falloff * (0.045 + uIntensity * 0.14) * uOpacity;

          // Additive RGB weighting: blue/cyan base with subtle warm core so high density shifts toward amber/white
          vec3 color = vec3(
            0.35 + 0.55 * falloff,
            0.62 + 0.35 * falloff,
            1.0
          );

          gl_FragColor = vec4(color * energy, energy);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  public setViewport(heightPx: number, pixelRatio: number, fovDeg: number = 42): void {
    const tanHalfFov = Math.tan(((fovDeg * 0.5) * Math.PI) / 180);
    this.material.uniforms.uScale.value = (heightPx * pixelRatio) / (2.0 * tanHalfFov);
  }

  public syncRange(
    startIdx: number,
    endIdx: number,
    opacity: number,
    intensity: number
  ): void {
    const valid = opacity > 0.01 && endIdx >= startIdx && startIdx >= 0;
    this.points.visible = valid;
    if (!valid) return;

    const clampedStart = Math.max(0, startIdx);
    const clampedEnd = Math.min(this.totalPoints - 1, endIdx);
    this.points.geometry.setDrawRange(clampedStart, Math.max(0, clampedEnd - clampedStart + 1));
    this.material.uniforms.uOpacity.value = opacity;
    this.material.uniforms.uIntensity.value = intensity;
  }

  public dispose(): void {
    this.points.geometry.dispose();
    this.material.dispose();
  }
}
