"""
Sanitize Google Maps Timeline.json and pack into compact binary + metadata
for the 3D Globe Timeline Browser.
"""

import bisect
import json
import math
import os
import struct
from collections import Counter
from datetime import datetime, timezone

INPUT_PATH = os.path.join(os.path.dirname(__file__), "..", "Timeline.json")
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "app", "public", "data")
REPORT_PATH = os.path.join(os.path.dirname(__file__), "..", "sanitization_report.json")

# Mode enum (uint8)
MODE_UNKNOWN = 0
MODE_WALKING = 1
MODE_CYCLING = 2
MODE_VEHICLE = 3
MODE_TRANSIT = 4
MODE_FERRY = 5
MODE_FLYING = 6
MODE_VISIT = 7

MODE_NAMES = {
    MODE_UNKNOWN: "unknown",
    MODE_WALKING: "walking",
    MODE_CYCLING: "cycling",
    MODE_VEHICLE: "vehicle",
    MODE_TRANSIT: "transit",
    MODE_FERRY: "ferry",
    MODE_FLYING: "flying",
    MODE_VISIT: "visit",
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
    # Check a small window back in case intervals overlap
    for j in range(idx, max(-1, idx - 5), -1):
        st, et, val = intervals[j]
        if st <= ts <= et:
            return val
    return None


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    print(f"Loading {INPUT_PATH} ...")
    with open(INPUT_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)

    print(f"Loaded {len(data):,} top-level records.")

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
            g = parse_geo(vis.get("topCandidate", {}).get("placeLocation"))
            if g:
                visit_intervals.append((st, et, MODE_VISIT))
                fallback_pts.append((st, g[0], g[1], MODE_VISIT))
                fallback_pts.append((et, g[0], g[1], MODE_VISIT))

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
                # Conflicting simultaneous timestamp; keep first
                stats["dropped_same_ts_conflict"] += 1
                continue
        deduped.append(pt)

    print(f"After dedup & flight-window removal: {len(deduped):,}")

    # Step 2: Iterative A->B->A spike filter (burst lengths 1..3)
    # Catches GPS/cell-tower glitches that jump far away and jump right back
    cleaned = deduped
    for pass_num in range(3):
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
                # Check if we return near prev_pt within 1..3 points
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
    # Each output item: (ts, lat, lon, mode, is_segment_start)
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

        # Check if a flight happened between p_ts and ts
        crossed_flight = False
        f_idx = bisect.bisect_left(flight_starts, p_ts)
        if f_idx < len(flight_windows) and flight_windows[f_idx][0] <= ts:
            crossed_flight = True

        # Detect impossible teleport
        is_teleport = (dist > 2.0 and dt <= 60.0) or (dist > 5.0 and spd_kmh > 320.0)
        if is_teleport and not crossed_flight:
            # Look ahead to see if subsequent points stay near the new location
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
                # Genuine relocation with missing intermediate GPS -> split segment
                stats["segment_splits_teleport_gap"] += 1
                final_pts.append((ts, lat, lon, mode, 1))
                continue

        # Normal segment break rules so we never draw long straight lines across gaps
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

    # Write compact binary file: 16 bytes per point (<IffBBH)
    bin_path = os.path.join(OUT_DIR, "timeline.bin")
    with open(bin_path, "wb") as bf:
        for ts, lat, lon, mode, seg_start in final_pts:
            ts_off = max(0, int(round(ts - base_ts)))
            bf.write(struct.pack("<IffBBH", ts_off, lat, lon, mode, seg_start, 0))

    bin_size = os.path.getsize(bin_path)

    # Sort monthly counts chronologically
    monthly_list = [{"month": k, "count": monthly_counts[k]} for k in sorted(monthly_counts.keys())]

    meta = {
        "version": 1,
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
