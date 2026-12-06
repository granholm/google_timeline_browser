# Timeline Globe

An interactive, local-first 3D globe browser for visualizing your Google Maps Location History (`Timeline.json`).

Built with **Three.js**, **React**, **TypeScript**, and **Python**, it sanitizes GPS glitches offline and renders decades of travel history at 60 FPS with glowing route trails, curved flight arcs, a tight GPU density heatmap, and an optional high-resolution dark street & lake map that fades in automatically as you zoom down to neighborhood scale (~5 km²).

## Features

- **Offline GPS Sanitization** (`scripts/sanitize_timeline.py`):
  - Reconciles `timelinePath`, `visit`, and `activity` records and removes duplicates.
  - Filters A→B→A GPS/cell-tower spikes and impossible-velocity teleports while preserving commercial flights.
  - Splits disconnected time/distance gaps so no stray straight lines cross the globe.
  - Packs cleaned data into a compact binary format (`~16 bytes/point`) for instant browser loading.
- **Stylized 3D Globe & Street-Level Zoom**:
  - 100% offline Natural Earth 50m dark-earth globe with vector coastlines, subtle horizon glow, and starfield.
  - Smooth zoom from planetary scale down to ~5 km² with altitude-scaled pan/zoom controls.
  - Optional **CARTO Dark Matter** street, lake, and place-name tile overlay that crossfades in smoothly when zoomed close.
- **GPU-Accelerated Visualization**:
  - Glowing travel paths colored by **Recency** or **Transport Mode** (`Driving`, `Walking`, `Cycling`, `Transit`, `Ferry`, `Flying`) with configurable trail windows (`24h`, `7d`, `30d`, `All`).
  - Elevated parabolic great-circle **flight arcs**.
  - Tight, world-space **GPU additive heatmap** (`Auto`, `Both`, `Lines`, or `Heat` mode + intensity slider).
- **Playback & Date Controls**:
  - Speed presets from `Paused` and `1x` (realtime) up to `1,000,000x`, plus a logarithmic fine-speed slider (up to `2,000,000x`).
  - Date range presets (`All Time`, `Last Year`, `30 Days`, single year), custom `From`/`To` pickers, bottom timeline scrubber, and a clickable monthly activity sparkline.

---

## Requirements

- **Python 3.10+** (standard library only — no `pip` packages required)
- **Node.js 18+** and **npm**
- Your Google Maps Location History export (`Timeline.json`)
- *(Optional)* A free **CARTO Basemaps API key** from [carto.com/basemaps/apikey](https://carto.com/basemaps/apikey) for the zoomed-in street & lake map overlay

---

## Quick Start

### 1. Export your `Timeline.json`

On your phone (Google Maps on-device Timeline):
- **iOS**: Google Maps → Profile → *Your Timeline* → `⋯` → *Location and privacy settings* → *Export Timeline data*
- **Android**: *Settings* → *Location* → *Location services* → *Timeline* → *Export Timeline data*

Place the exported `Timeline.json` file in the root directory of this repository (`./Timeline.json`).

### 2. Sanitize & pack the data locally

```bash
python scripts/sanitize_timeline.py
```

This runs 100% offline and generates:
- `app/public/data/timeline.bin` (compact binary point stream)
- `app/public/data/timeline_meta.json` (metadata, flights, monthly histogram)
- `sanitization_report.json` (summary of removed spikes, duplicates, and splits)

### 3. *(Optional)* Configure CARTO API key for zoomed-in street maps

Copy `app/.env.example` to `app/.env.local` and add your free CARTO basemaps key:

```bash
cp app/.env.example app/.env.local
```

Edit `app/.env.local`:
```env
CARTO_API_KEY=your_carto_api_key_here
```

> **Note:** `CARTO_API_KEY` has no `VITE_` prefix and is only read server-side by the Vite dev/preview proxy (`/api/vtiles/...`), so it is never bundled into client-side JavaScript. Vector tiles are fetched at even zoom steps (`6, 8, 10, 12, 14`) with debouncing and browser `Cache API` persistence to minimize API requests. If you skip this step, simply toggle off **Street & Lake Map on Zoom** in the sidebar to use the 100% offline stylized globe.

### 4. Install dependencies & run the app

```bash
cd app
npm install
npm run dev
```

Open **http://localhost:5173/** in your browser.

---

## Controls & Shortcuts

| Control / Key | Action |
| --- | --- |
| **Left-drag** | Rotate / pan the globe |
| **Scroll wheel** | Zoom from planetary view down to ~5 km² |
| **`Space`** | Play / Pause timeline playback |
| **`←` / `→`** | Step backward / forward in time |
| **Click sparkline** | Jump directly to any month |

---

## Privacy & Security

- **Local-only data**: `Timeline.json`, `sanitization_report.json`, and `app/public/data/` are all excluded in `.gitignore` and never leave your machine.
- **Protected API key**: `app/.env.local` is gitignored and proxied server-side via a strict tile-coordinate route (`/api/tiles/{z}/{x}/{y}[@2x].png`) in `app/vite.config.ts`.
- **Offline globe geometry**: Country and coastline data is bundled locally from `world-atlas`.
