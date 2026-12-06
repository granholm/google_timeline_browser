"""
Sanitize Google Maps Timeline.json, enrich with semantic visit types and offline
city/country reverse geocoding (GeoNames cities5000), and pack into compact
binary + metadata for the 3D Globe Timeline Browser.
"""

import bisect
import io
import json
import math
import os
import struct
import urllib.request
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone

ROOT_DIR = os.path.join(os.path.dirname(__file__), "..")
INPUT_PATH = os.path.join(ROOT_DIR, "Timeline.json")
OUT_DIR = os.path.join(ROOT_DIR, "app", "public", "data")
REPORT_PATH = os.path.join(ROOT_DIR, "sanitization_report.json")
CACHE_DIR = os.path.join(os.path.dirname(__file__), ".cache")
CITIES_TXT_PATH = os.path.join(CACHE_DIR, "cities5000.txt")
GEONAMES_URL = "https://download.geonames.org/export/dump/cities5000.zip"

# Mode enum (uint8)
MODE_UNKNOWN = 0
MODE_WALKING = 1
MODE_CYCLING = 2
MODE_VEHICLE = 3
MODE_TRANSIT = 4
MODE_FERRY = 5
MODE_FLYING = 6
MODE_VISIT = 7
MODE_HOME = 8
MODE_WORK = 9
MODE_SAVED_PLACE = 10

MODE_NAMES = {
    MODE_UNKNOWN: "unknown",
    MODE_WALKING: "walking",
    MODE_CYCLING: "cycling",
    MODE_VEHICLE: "vehicle",
    MODE_TRANSIT: "transit",
    MODE_FERRY: "ferry",
    MODE_FLYING: "flying",
    MODE_VISIT: "visit",
    MODE_HOME: "home",
    MODE_WORK: "work",
    MODE_SAVED_PLACE: "saved_place",
}

ACTIVITY_TO_MODE = {
    "walking": MODE_WALKING,
    "running": MODE_WALKING,
    "hiking": MODE_WALKING,
    "cycling": MODE_CYCLING,
    "skiing": MODE_CYCLING,
    "in passenger vehicle": MODE_VEHICLE,
    "in taxi": MODE_VEHICLE,
    "motorcycling": MODE_VEHICLE,
    "in train": MODE_TRANSIT,
    "in bus": MODE_TRANSIT,
    "in subway": MODE_TRANSIT,
    "in tram": MODE_TRANSIT,
    "in ferry": MODE_FERRY,
    "sailing": MODE_FERRY,
    "boating": MODE_FERRY,
    "flying": MODE_FLYING,
}

SEMANTIC_VISIT_TO_MODE = {
    "home": MODE_HOME,
    "inferred home": MODE_HOME,
    "work": MODE_WORK,
    "inferred work": MODE_WORK,
    "aliased location": MODE_SAVED_PLACE,
    "searched address": MODE_SAVED_PLACE,
}


def parse_geo(s: str | None) -> tuple[float, float] | None:
    if not s or not isinstance(s, str) or not s.startswith("geo:"):
        return None
    parts = s[4:].split(",")
    if len(parts) != 2:
        return None
    try:
        lat = float(parts[0])
        lon = float(parts[1])
    except ValueError:
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None
    if abs(lat) < 1e-6 and abs(lon) < 1e-6:
        return None
    return lat, lon


def parse_ts(s: str) -> float:
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp * 0.5) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl * 0.5) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def lookup_interval(starts: list[float], intervals: list[tuple[float, float, int]], ts: float) -> int | None:
    idx = bisect.bisect_right(starts, ts) - 1
    for j in range(idx, max(-1, idx - 5), -1):
        st, et, val = intervals[j]
        if st <= ts <= et:
            return val
    return None


class OfflineCityGeocoder:
    """Zero-dependency offline nearest-city reverse geocoder backed by GeoNames cities5000."""

    def __init__(self) -> None:
        self.grid: dict[tuple[int, int], list[tuple[float, float, str]]] = defaultdict(list)
        self.memo: dict[tuple[int, int], str] = {}
        self.ready = False
        self._load()

    def _ensure_file(self) -> bool:
        if os.path.isfile(CITIES_TXT_PATH):
            return True
        os.makedirs(CACHE_DIR, exist_ok=True)
        print("Downloading GeoNames cities5000.zip for offline reverse geocoding...")
        try:
            req = urllib.request.Request(
                GEONAMES_URL, headers={"User-Agent": "timeline-globe-browser/1.0"}
            )
            with urllib.request.urlopen(req, timeout=25) as resp:
                raw = resp.read()
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                with zf.open("cities5000.txt") as src, open(CITIES_TXT_PATH, "wb") as dst:
                    dst.write(src.read())
            print(f"Cached offline city index at {CITIES_TXT_PATH}")
            return True
        except Exception as exc:
            print(f"Warning: could not fetch GeoNames cities5000 ({exc}); continuing without city names.")
            return False

    def _load(self) -> None:
        if not self._ensure_file():
            return
        count = 0
        with open(CITIES_TXT_PATH, "r", encoding="utf-8") as f:
            for line in f:
                cols = line.split("\t")
                if len(cols) < 9:
                    continue
                try:
                    lat = float(cols[4])
                    lon = float(cols[5])
                except ValueError:
                    continue
                name = cols[1].strip()
                cc = cols[8].strip()
                if not name:
                    continue
                label = f"{name}, {cc}" if cc else name
                cell = (int(math.floor(lat)), int(math.floor(lon)))
                self.grid[cell].append((lat, lon, label))
                count += 1
        self.ready = count > 0
        print(f"Loaded {count:,} cities into offline geocoder grid.")

    def lookup(self, lat: float, lon: float, max_km: float = 65.0) -> str:
        if not self.ready:
            return ""
        # Quantize to ~0.015 deg (~1.6 km) for ultra-fast memoized lookups
        key = (int(round(lat * 65.0)), int(round(lon * 65.0)))
        cached = self.memo.get(key)
        if cached is not None:
            return cached

        clat = int(math.floor(lat))
        clon = int(math.floor(lon))
        cos_lat = max(0.1, math.cos(math.radians(lat)))

        best_label = ""
        best_d2 = float("inf")

        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                lon_cell = clon + dx
                if lon_cell < -180:
                    lon_cell += 360
                elif lon_cell >= 180:
                    lon_cell -= 360
                bucket = self.grid.get((clat + dy, lon_cell))
                if not bucket:
                    continue
                for c_lat, c_lon, label in bucket:
                    dlat = c_lat - lat
                    dlon = (c_lon - lon) * cos_lat
                    d2 = dlat * dlat + dlon * dlon
                    if d2 < best_d2:
                        best_d2 = d2
                        best_label = label

        # Convert angular degrees to km (~111.32 km/deg)
        if best_label and math.sqrt(best_d2) * 111.32 <= max_km:
            result = best_label
        else:
            result = ""

        self.memo[key] = result
        return result


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    print(f"Loading {INPUT_PATH} ...")
    with open(INPUT_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)

    print(f"Loaded {len(data):,} top-level records.")

    geocoder = OfflineCityGeocoder()

    path_pts: list[tuple[float, float, float]] = []  # (ts, lat, lon)
    fallback_pts: list[tuple[float, float, float, int]] = []  # (ts, lat, lon, mode)
    activity_intervals: list[tuple[float, float, int]] = []
    flight_windows: list[tuple[float, float]] = []
    flights: list[dict] = []
    visit_intervals: list[tuple[float, float, int]] = []
    stats = Counter()

    for item in data:
        st_str = item.get("startTime")
        et_str = item.get("endTime")
        if not st_str or not et_str:
            continue
        st = parse_ts(st_str)
        et = parse_ts(et_str)

        if "timelinePath" in item:
            stats["raw_timelinePath_segments"] += 1
            for p in item["timelinePath"]:
                g = parse_geo(p.get("point"))
                if g is None:
                    stats["dropped_invalid_geo"] += 1
                    continue
                off_min = float(p.get("durationMinutesOffsetFromStartTime", 0.0))
                ts = st + off_min * 60.0
                path_pts.append((ts, g[0], g[1]))
                stats["raw_path_points"] += 1

        elif "activity" in item:
            stats["raw_activities"] += 1
            act = item["activity"]
            act_type = (act.get("topCandidate", {}).get("type") or "unknown").lower()
            mode = ACTIVITY_TO_MODE.get(act_type, MODE_UNKNOWN)
            activity_intervals.append((st, et, mode))

            g1 = parse_geo(act.get("start"))
            g2 = parse_geo(act.get("end"))

            if mode == MODE_FLYING and g1 and g2:
                dist = haversine_km(g1[0], g1[1], g2[0], g2[1])
                if 50.0 <= dist <= 20000.0 and et > st:
                    flight_windows.append((st, et))
                    flights.append(
                        {
                            "startTs": int(round(st)),
                            "endTs": int(round(et)),
                            "startLat": round(g1[0], 5),
                            "startLon": round(g1[1], 5),
                            "endLat": round(g2[0], 5),
                            "endLon": round(g2[1], 5),
                            "distanceKm": round(dist, 1),
                            "startPlace": geocoder.lookup(g1[0], g1[1], max_km=80.0),
                            "endPlace": geocoder.lookup(g2[0], g2[1], max_km=80.0),
                        }
                    )
                    stats["flights_kept"] += 1
                else:
                    stats["flights_filtered_invalid"] += 1
            else:
                if g1:
                    fallback_pts.append((st, g1[0], g1[1], mode))
                if g2:
                    fallback_pts.append((et, g2[0], g2[1], mode))

        elif "visit" in item:
            stats["raw_visits"] += 1
            vis = item["visit"]
            tc = vis.get("topCandidate", {})
            g = parse_geo(tc.get("placeLocation"))
            if g:
                sem = (tc.get("semanticType") or "").strip().lower()
                vis_mode = SEMANTIC_VISIT_TO_MODE.get(sem, MODE_VISIT)
                visit_intervals.append((st, et, vis_mode))
                fallback_pts.append((st, g[0], g[1], vis_mode))
                fallback_pts.append((et, g[0], g[1], vis_mode))

    # Sort intervals for fast binary search
    activity_intervals.sort(key=lambda x: x[0])
    act_starts = [x[0] for x in activity_intervals]
    visit_intervals.sort(key=lambda x: x[0])
    vis_starts = [x[0] for x in visit_intervals]
    flight_windows.sort(key=lambda x: x[0])
    flights.sort(key=lambda x: x["startTs"])

    # Sort primary path points
    path_pts.sort(key=lambda x: x[0])
    path_ts_list = [p[0] for p in path_pts]

    # Merge fallback points only where no timelinePath point exists within +-300s
    merged: list[tuple[float, float, float, int]] = []
    for ts, lat, lon in path_pts:
        mode = lookup_interval(act_starts, activity_intervals, ts)
        if mode is None:
            mode = lookup_interval(vis_starts, visit_intervals, ts)
        if mode is None:
            mode = MODE_UNKNOWN
        merged.append((ts, lat, lon, mode))

    for ts, lat, lon, mode in fallback_pts:
        idx = bisect.bisect_left(path_ts_list, ts)
        near = False
        if idx < len(path_ts_list) and abs(path_ts_list[idx] - ts) <= 300.0:
            near = True
        if idx > 0 and abs(path_ts_list[idx - 1] - ts) <= 300.0:
            near = True
        if not near:
            merged.append((ts, lat, lon, mode))
            stats["fallback_points_added"] += 1
        else:
            stats["fallback_points_skipped_overlap"] += 1

    merged.sort(key=lambda x: x[0])
    print(f"Merged point count before filtering: {len(merged):,}")

    # Step 1: Remove points strictly inside flight windows (flights render as arcs)
    # and deduplicate exact/near-identical consecutive points
    flight_starts = [w[0] for w in flight_windows]

    def in_flight_window(ts: float) -> bool:
        idx = bisect.bisect_right(flight_starts, ts) - 1
        for j in range(idx, max(-1, idx - 3), -1):
            st, et = flight_windows[j]
            if st + 60.0 <= ts <= et - 60.0:
                return True
        return False

    deduped: list[tuple[float, float, float, int]] = []
    for pt in merged:
        ts, lat, lon, mode = pt
        if in_flight_window(ts):
            stats["dropped_inside_flight_window"] += 1
            continue
        if deduped:
            pts_prev = deduped[-1]
            dt = ts - pts_prev[0]
            d = haversine_km(pts_prev[1], pts_prev[2], lat, lon)
            if dt <= 5.0 and d < 0.015:
                stats["dropped_duplicate"] += 1
                continue
            if dt == 0.0 and d >= 0.015:
                stats["dropped_same_ts_conflict"] += 1
                continue
        deduped.append(pt)

    print(f"After dedup & flight-window removal: {len(deduped):,}")

    # Step 2: Iterative A->B->A spike filter (burst lengths 1..3)
    cleaned = deduped
    for _ in range(3):
        n = len(cleaned)
        drop = [False] * n
        removed_this_pass = 0
        i = 1
        while i < n - 1:
            if drop[i - 1]:
                i += 1
                continue
            prev_pt = cleaned[i - 1]
            curr_pt = cleaned[i]
            dt_in = curr_pt[0] - prev_pt[0]
            d_in = haversine_km(prev_pt[1], prev_pt[2], curr_pt[1], curr_pt[2])
            spd_in = (d_in / (dt_in / 3600.0)) if dt_in > 0 else 999999.0

            is_suspicious_jump = (d_in > 1.5 and dt_in <= 120.0) or (d_in > 3.0 and spd_in > 250.0)
            if is_suspicious_jump:
                matched_k = 0
                for k in (1, 2, 3):
                    if i + k >= n:
                        break
                    after_pt = cleaned[i + k]
                    dt_span = after_pt[0] - prev_pt[0]
                    if dt_span > 3600.0:
                        break
                    d_return = haversine_km(prev_pt[1], prev_pt[2], after_pt[1], after_pt[2])
                    if d_return < max(1.5, d_in * 0.25):
                        matched_k = k
                        break
                if matched_k > 0:
                    for j in range(i, i + matched_k):
                        drop[j] = True
                        removed_this_pass += 1
                    i += matched_k
                    continue
            i += 1

        if removed_this_pass == 0:
            break
        cleaned = [pt for idx, pt in enumerate(cleaned) if not drop[idx]]
        stats["dropped_aba_spikes"] += removed_this_pass

    print(f"After A->B->A spike filter: {len(cleaned):,} (removed {stats['dropped_aba_spikes']:,})")

    # Step 3: Forward velocity/teleport filter with lookahead + segment break assignment
    final_pts: list[tuple[float, float, float, int, int]] = []
    n = len(cleaned)
    for i in range(n):
        ts, lat, lon, mode = cleaned[i]
        if not final_pts:
            final_pts.append((ts, lat, lon, mode, 1))
            continue

        p_ts, p_lat, p_lon, _, _ = final_pts[-1]
        dt = ts - p_ts
        dist = haversine_km(p_lat, p_lon, lat, lon)
        spd_kmh = (dist / (dt / 3600.0)) if dt > 0 else 999999.0

        crossed_flight = False
        f_idx = bisect.bisect_left(flight_starts, p_ts)
        if f_idx < len(flight_windows) and flight_windows[f_idx][0] <= ts:
            crossed_flight = True

        is_teleport = (dist > 2.0 and dt <= 60.0) or (dist > 5.0 and spd_kmh > 320.0)
        if is_teleport and not crossed_flight:
            stays_new = False
            if i + 1 < n:
                nxt = cleaned[i + 1]
                d_to_new = haversine_km(lat, lon, nxt[1], nxt[2])
                d_to_old = haversine_km(p_lat, p_lon, nxt[1], nxt[2])
                if d_to_new < d_to_old and d_to_new < max(5.0, dist * 0.25):
                    stays_new = True

            if not stays_new:
                stats["dropped_teleport_outliers"] += 1
                continue
            else:
                stats["segment_splits_teleport_gap"] += 1
                final_pts.append((ts, lat, lon, mode, 1))
                continue

        seg_start = 0
        if crossed_flight:
            seg_start = 1
            stats["segment_splits_flight"] += 1
        elif dt > 6 * 3600:
            seg_start = 1
            stats["segment_splits_time_gap"] += 1
        elif dist > 50.0 and dt > 1800:
            seg_start = 1
            stats["segment_splits_distance_gap"] += 1
        elif dist > 2.0 and spd_kmh > 300.0:
            seg_start = 1
            stats["segment_splits_speed_cap"] += 1

        final_pts.append((ts, lat, lon, mode, seg_start))

    print(f"Final sanitized points: {len(final_pts):,}")

    # Reverse-geocode each point into a compact places string table (uint16 index)
    places: list[str] = [""]
    place_to_idx: dict[str, int] = {"": 0}
    point_place_indices: list[int] = []

    for _, lat, lon, _, _ in final_pts:
        label = geocoder.lookup(lat, lon)
        p_idx = place_to_idx.get(label)
        if p_idx is None:
            if len(places) < 65535:
                p_idx = len(places)
                places.append(label)
                place_to_idx[label] = p_idx
            else:
                p_idx = 0
        point_place_indices.append(p_idx)

    print(f"Resolved {len(places) - 1:,} unique cities/places offline.")

    # Compute summary stats, total distance, and monthly histogram
    base_ts = int(math.floor(final_pts[0][0]))
    min_ts = int(math.floor(final_pts[0][0]))
    max_ts = int(math.ceil(final_pts[-1][0]))

    total_ground_km = 0.0
    segment_count = 0
    mode_counts = Counter()
    monthly_counts: dict[str, int] = {}

    for idx, (ts, lat, lon, mode, seg_start) in enumerate(final_pts):
        mode_counts[MODE_NAMES.get(mode, "unknown")] += 1
        ym = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m")
        monthly_counts[ym] = monthly_counts.get(ym, 0) + 1
        if seg_start:
            segment_count += 1
        elif idx > 0:
            p = final_pts[idx - 1]
            total_ground_km += haversine_km(p[1], p[2], lat, lon)

    total_flight_km = sum(fl["distanceKm"] for fl in flights)

    # Write compact binary file: 16 bytes per point (<IffBBH: tsOff, lat, lon, mode, segStart, placeIdx)
    bin_path = os.path.join(OUT_DIR, "timeline.bin")
    with open(bin_path, "wb") as bf:
        for (ts, lat, lon, mode, seg_start), p_idx in zip(final_pts, point_place_indices):
            ts_off = max(0, int(round(ts - base_ts)))
            bf.write(struct.pack("<IffBBH", ts_off, lat, lon, mode, seg_start, p_idx))

    bin_size = os.path.getsize(bin_path)
    monthly_list = [{"month": k, "count": monthly_counts[k]} for k in sorted(monthly_counts.keys())]

    meta = {
        "version": 2,
        "baseTimestamp": base_ts,
        "minTimestamp": min_ts,
        "maxTimestamp": max_ts,
        "pointCount": len(final_pts),
        "segmentCount": segment_count,
        "totalGroundKm": round(total_ground_km, 1),
        "totalFlightKm": round(total_flight_km, 1),
        "flightCount": len(flights),
        "modeNames": [MODE_NAMES[i] for i in range(len(MODE_NAMES))],
        "modeCounts": dict(mode_counts),
        "monthlyCounts": monthly_list,
        "places": places,
        "flights": flights,
        "sanitization": {
            "rawPathPoints": stats["raw_path_points"],
            "fallbackPointsAdded": stats["fallback_points_added"],
            "droppedDuplicates": stats["dropped_duplicate"] + stats["dropped_same_ts_conflict"],
            "droppedInsideFlightWindow": stats["dropped_inside_flight_window"],
            "droppedAbaSpikes": stats["dropped_aba_spikes"],
            "droppedTeleportOutliers": stats["dropped_teleport_outliers"],
            "segmentSplits": (
                stats["segment_splits_teleport_gap"]
                + stats["segment_splits_flight"]
                + stats["segment_splits_time_gap"]
                + stats["segment_splits_distance_gap"]
                + stats["segment_splits_speed_cap"]
            ),
        },
    }

    meta_path = os.path.join(OUT_DIR, "timeline_meta.json")
    with open(meta_path, "w", encoding="utf-8") as mf:
        json.dump(meta, mf, separators=(",", ":"))

    report = {
        "inputFile": "Timeline.json",
        "outputBinary": "app/public/data/timeline.bin",
        "outputBinaryBytes": bin_size,
        "dateRangeUtc": {
            "start": datetime.fromtimestamp(min_ts, tz=timezone.utc).isoformat(),
            "end": datetime.fromtimestamp(max_ts, tz=timezone.utc).isoformat(),
        },
        "finalPointCount": len(final_pts),
        "segmentCount": segment_count,
        "uniqueCities": len(places) - 1,
        "totalGroundKm": round(total_ground_km, 1),
        "totalFlightKm": round(total_flight_km, 1),
        "flightCount": len(flights),
        "modeCounts": dict(mode_counts),
        "stats": dict(stats),
    }
    with open(REPORT_PATH, "w", encoding="utf-8") as rf:
        json.dump(report, rf, indent=2)

    print(f"Wrote {bin_path} ({bin_size / (1024 * 1024):.2f} MB)")
    print(f"Wrote {meta_path}")
    print(f"Wrote {REPORT_PATH}")
    print("Sanitization summary:", json.dumps(meta["sanitization"], indent=2))
    print(f"Ground distance: {total_ground_km:,.1f} km | Flight distance: {total_flight_km:,.1f} km ({len(flights)} flights)")


if __name__ == "__main__":
    main()
