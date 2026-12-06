import * as THREE from 'three';
import { FlightRecord } from '../data/timelineData';
import { buildFlightArcPoints, GLOBE_RADIUS } from '../utils/geo';

export class FlightArcLayer {
  public readonly lines: THREE.LineSegments;
  private readonly material: THREE.ShaderMaterial;
  private readonly baseTs: number;

  constructor(flights: FlightRecord[], baseTs: number) {
    this.baseTs = baseTs;
    const segmentsPerFlight = 48;
    const totalSegs = flights.length * segmentsPerFlight;

    const positions = new Float32Array(totalSegs * 6);
    const arcT = new Float32Array(totalSegs * 2);
    const startTsArr = new Float32Array(totalSegs * 2);
    const endTsArr = new Float32Array(totalSegs * 2);

    let s = 0;
    for (const fl of flights) {
      const pts = buildFlightArcPoints(
        fl.startLat,
        fl.startLon,
        fl.endLat,
        fl.endLon,
        segmentsPerFlight,
        GLOBE_RADIUS + 0.045
      );
      const stOff = fl.startTs - baseTs;
      const etOff = Math.max(stOff + 60, fl.endTs - baseTs);

      for (let i = 0; i < segmentsPerFlight; i++) {
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p6 = s * 6;
        positions[p6] = p1.x;
        positions[p6 + 1] = p1.y;
        positions[p6 + 2] = p1.z;
        positions[p6 + 3] = p2.x;
        positions[p6 + 4] = p2.y;
        positions[p6 + 5] = p2.z;

        const p2i = s * 2;
        arcT[p2i] = i / segmentsPerFlight;
        arcT[p2i + 1] = (i + 1) / segmentsPerFlight;

        startTsArr[p2i] = stOff;
        startTsArr[p2i + 1] = stOff;
        endTsArr[p2i] = etOff;
        endTsArr[p2i + 1] = etOff;
        s++;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aArcT', new THREE.BufferAttribute(arcT, 1));
    geometry.setAttribute('aStartTs', new THREE.BufferAttribute(startTsArr, 1));
    geometry.setAttribute('aEndTs', new THREE.BufferAttribute(endTsArr, 1));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uRangeStart: { value: 0 },
        uCurrentTime: { value: 0 },
        uOpacity: { value: 0.9 },
      },
      vertexShader: `
        attribute float aArcT;
        attribute float aStartTs;
        attribute float aEndTs;
        uniform float uRangeStart;
        uniform float uCurrentTime;
        varying float vAlpha;
        varying vec3 vColor;

        void main() {
          if (aEndTs < uRangeStart || uCurrentTime < aStartTs) {
            vAlpha = 0.0;
            vColor = vec3(0.0);
          } else {
            float progress = clamp((uCurrentTime - aStartTs) / max(1.0, aEndTs - aStartTs), 0.0, 1.0);
            if (aArcT > progress) {
              vAlpha = 0.0;
              vColor = vec3(0.0);
            } else {
              float isActive = step(progress, 0.999);
              float distToHead = max(0.0, progress - aArcT);
              float headGlow = isActive * smoothstep(0.22, 0.0, distToHead);
              float archGlow = sin(aArcT * 3.14159265);

              vAlpha = mix(0.26 + archGlow * 0.24, 1.0, headGlow);
              vec3 baseCol = mix(vec3(1.0, 0.48, 0.16), vec3(1.0, 0.78, 0.30), archGlow);
              vColor = mix(baseCol, vec3(1.0, 0.98, 0.90), headGlow * 0.85);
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
          if (a < 0.02) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.lines = new THREE.LineSegments(geometry, this.material);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 7;
  }

  public update(rangeStartTs: number, currentTs: number, visible: boolean): void {
    this.lines.visible = visible;
    if (!visible) return;
    this.material.uniforms.uRangeStart.value = rangeStartTs - this.baseTs;
    this.material.uniforms.uCurrentTime.value = currentTs - this.baseTs;
  }

  public dispose(): void {
    this.lines.geometry.dispose();
    this.material.dispose();
  }
}
