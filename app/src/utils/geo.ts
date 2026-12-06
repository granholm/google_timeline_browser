import * as THREE from 'three';

export const GLOBE_RADIUS = 100;

/**
 * Convert geographic latitude & longitude (degrees) to a 3D Cartesian position
 * on a sphere of radius `radius`.
 * Standard Three.js sphere UV alignment:
 *   phi = (90 - lat) * deg2rad
 *   theta = (lon + 180) * deg2rad
 */
export function latLonToVec3(
  lat: number,
  lon: number,
  radius: number = GLOBE_RADIUS,
  out: THREE.Vector3 = new THREE.Vector3()
): THREE.Vector3 {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lon + 180) * Math.PI) / 180;
  const sinPhi = Math.sin(phi);
  out.set(
    -radius * sinPhi * Math.cos(theta),
    radius * Math.cos(phi),
    radius * sinPhi * Math.sin(theta)
  );
  return out;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dp * 0.5) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl * 0.5) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Build an elevated great-circle arc between two lat/lon points for flight rendering.
 */
export function buildFlightArcPoints(
  startLat: number,
  startLon: number,
  endLat: number,
  endLon: number,
  segments: number = 48,
  baseRadius: number = GLOBE_RADIUS + 0.35
): THREE.Vector3[] {
  const vStart = latLonToVec3(startLat, startLon, 1).normalize();
  const vEnd = latLonToVec3(endLat, endLon, 1).normalize();
  const dot = THREE.MathUtils.clamp(vStart.dot(vEnd), -1, 1);
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);

  // Peak altitude scales smoothly with angular distance
  const maxLift = Math.min(28, Math.max(2.2, (omega / Math.PI) * 34));

  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const p = new THREE.Vector3();
    if (sinOmega < 1e-5) {
      p.copy(vStart).lerp(vEnd, t).normalize();
    } else {
      const a = Math.sin((1 - t) * omega) / sinOmega;
      const b = Math.sin(t * omega) / sinOmega;
      p.set(
        vStart.x * a + vEnd.x * b,
        vStart.y * a + vEnd.y * b,
        vStart.z * a + vEnd.z * b
      ).normalize();
    }
    const lift = Math.sin(t * Math.PI) * maxLift;
    p.multiplyScalar(baseRadius + lift);
    pts.push(p);
  }
  return pts;
}
