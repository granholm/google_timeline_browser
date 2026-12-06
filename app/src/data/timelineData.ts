import { haversineKm } from '../utils/geo';

export interface FlightRecord {
  startTs: number;
  endTs: number;
  startLat: number;
  startLon: number;
  endLat: number;
  endLon: number;
  distanceKm: number;
  startPlace?: string;
  endPlace?: string;
}

export interface MonthlyCount {
  month: string; // YYYY-MM
  count: number;
}

export interface TimelineMeta {
  version: number;
  baseTimestamp: number;
  minTimestamp: number;
  maxTimestamp: number;
  pointCount: number;
  segmentCount: number;
  totalGroundKm: number;
  totalFlightKm: number;
  flightCount: number;
  modeNames: string[];
  modeCounts: Record<string, number>;
  monthlyCounts: MonthlyCount[];
  places?: string[];
  flights: FlightRecord[];
  sanitization: {
    rawPathPoints: number;
    fallbackPointsAdded: number;
    droppedDuplicates: number;
    droppedInsideFlightWindow: number;
    droppedAbaSpikes: number;
    droppedTeleportOutliers: number;
    segmentSplits: number;
  };
}

export interface TimelineDataset {
  meta: TimelineMeta;
  count: number;
  timestamps: Float64Array;
  lats: Float32Array;
  lons: Float32Array;
  modes: Uint8Array;
  segStarts: Uint8Array;
  placeIndices: Uint16Array;
  cumulativeKm: Float32Array;
}

export const MODE_COLORS: Record<number, [number, number, number]> = {
  0: [0.35, 0.78, 1.0],   // unknown: electric cyan
  1: [0.22, 0.94, 0.65],  // walking: mint emerald
  2: [0.65, 0.96, 0.25],  // cycling: lime
  3: [0.22, 0.74, 0.98],  // vehicle: sky cyan
  4: [0.68, 0.50, 1.0],   // transit: violet
  5: [0.15, 0.88, 0.92],  // ferry: aqua
  6: [1.0, 0.62, 0.22],   // flying: amber
  7: [0.45, 0.62, 0.95],  // visit: soft blue
  8: [0.38, 0.75, 1.0],   // home: sky blue
  9: [0.60, 0.55, 1.0],   // work: indigo
  10: [0.28, 0.88, 0.82], // saved place: teal
};

export const MODE_LABELS: Record<number, string> = {
  0: 'Transit / GPS',
  1: 'Walking',
  2: 'Cycling',
  3: 'Driving',
  4: 'Public Transit',
  5: 'Ferry',
  6: 'Flying',
  7: 'Visit',
  8: 'Home',
  9: 'Work',
  10: 'Saved Place',
};

export async function loadTimelineDataset(): Promise<TimelineDataset> {
  const [metaRes, binRes] = await Promise.all([
    fetch('/data/timeline_meta.json'),
    fetch('/data/timeline.bin'),
  ]);

  if (!metaRes.ok || !binRes.ok) {
    throw new Error('Failed to load sanitized timeline data from /data/');
  }

  const meta: TimelineMeta = await metaRes.json();
  const buffer = await binRes.arrayBuffer();
  const view = new DataView(buffer);

  const count = Math.floor(buffer.byteLength / 16);
  const timestamps = new Float64Array(count);
  const lats = new Float32Array(count);
  const lons = new Float32Array(count);
  const modes = new Uint8Array(count);
  const segStarts = new Uint8Array(count);
  const placeIndices = new Uint16Array(count);
  const cumulativeKm = new Float32Array(count);

  const baseTs = meta.baseTimestamp;
  let totalKm = 0;

  for (let i = 0; i < count; i++) {
    const off = i * 16;
    const tsOff = view.getUint32(off, true);
    const lat = view.getFloat32(off + 4, true);
    const lon = view.getFloat32(off + 8, true);
    const mode = view.getUint8(off + 12);
    const segStart = view.getUint8(off + 13);
    const placeIdx = view.getUint16(off + 14, true);

    timestamps[i] = baseTs + tsOff;
    lats[i] = lat;
    lons[i] = lon;
    modes[i] = mode;
    segStarts[i] = segStart;
    placeIndices[i] = placeIdx;

    if (i > 0 && segStart === 0) {
      totalKm += haversineKm(lats[i - 1], lons[i - 1], lat, lon);
    }
    cumulativeKm[i] = totalKm;
  }

  return {
    meta,
    count,
    timestamps,
    lats,
    lons,
    modes,
    segStarts,
    placeIndices,
    cumulativeKm,
  };
}

/**
 * Binary search: returns index of the last point with timestamps[i] <= targetTs
 * (or -1 if targetTs < timestamps[0]).
 */
export function findIndexAtTime(timestamps: Float64Array, targetTs: number): number {
  let lo = 0;
  let hi = timestamps.length - 1;
  if (hi < 0 || targetTs < timestamps[0]) return -1;
  if (targetTs >= timestamps[hi]) return hi;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (timestamps[mid] <= targetTs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi;
}
