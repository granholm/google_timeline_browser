import React from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Compass,
  FastForward,
  Flame,
  Gauge,
  Map as MapIcon,
  Pause,
  Plane,
  Play,
  Repeat,
  Rewind,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { TimelineMeta } from '../data/timelineData';
import { ColorMode, GlobeSettings, LayerMode } from '../globe/GlobeCanvas';
import { ActivitySparkline } from './ActivitySparkline';

interface ControlSidebarProps {
  meta: TimelineMeta;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  speed: number;
  onChangeSpeed: (speed: number) => void;
  loop: boolean;
  onToggleLoop: () => void;
  currentTs: number;
  onStep: (direction: -1 | 1) => void;
  onRestartRange: () => void;
  onJumpToTimestamp: (ts: number) => void;
  settings: GlobeSettings;
  onUpdateSettings: (patch: Partial<GlobeSettings>) => void;
  onResetCamera: () => void;
}

const SPEED_PRESETS: { label: string; value: number }[] = [
  { label: 'Paused', value: 0 },
  { label: '1x', value: 1 },
  { label: '60x', value: 60 },
  { label: '1,000x', value: 1000 },
  { label: '10k×', value: 10000 },
  { label: '100k×', value: 100000 },
  { label: '500k×', value: 500000 },
  { label: '1M×', value: 1000000 },
];

const TRAIL_PRESETS: { label: string; sec: number }[] = [
  { label: '24h', sec: 86400 },
  { label: '7d', sec: 7 * 86400 },
  { label: '30d', sec: 30 * 86400 },
  { label: 'All', sec: 0 },
];

function tsToDateInput(ts: number): string {
  const d = new Date(ts * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dateInputToTs(val: string, endOfDay: boolean): number | null {
  if (!val) return null;
  const parts = val.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return (
    Date.UTC(
      parts[0],
      parts[1] - 1,
      parts[2],
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0
    ) / 1000
  );
}

function formatSpeedRate(speed: number): string {
  if (speed <= 0) return 'Paused';
  if (speed === 1) return 'Realtime (1s / s)';
  if (speed < 120) return `${Math.round(speed)}x (${Math.round(speed)}s / s)`;
  if (speed < 7200) return `${Math.round(speed).toLocaleString()}x (${(speed / 60).toFixed(1)} min / s)`;
  if (speed < 172800) return `${Math.round(speed).toLocaleString()}x (${(speed / 3600).toFixed(1)} hr / s)`;
  return `${Math.round(speed).toLocaleString()}x (${(speed / 86400).toFixed(1)} days / s)`;
}

export const ControlSidebar: React.FC<ControlSidebarProps> = ({
  meta,
  collapsed,
  onToggleCollapsed,
  isPlaying,
  onTogglePlay,
  speed,
  onChangeSpeed,
  loop,
  onToggleLoop,
  currentTs,
  onStep,
  onRestartRange,
  onJumpToTimestamp,
  settings,
  onUpdateSettings,
  onResetCamera,
}) => {
  const minYear = new Date(meta.minTimestamp * 1000).getUTCFullYear();
  const maxYear = new Date(meta.maxTimestamp * 1000).getUTCFullYear();
  const years: number[] = [];
  for (let y = maxYear; y >= minYear; y--) years.push(y);

  // Logarithmic slider: 0..6.3 -> 1x .. 2,000,000x
  const sliderLogVal = speed > 0 ? Math.log10(Math.max(1, speed)) : 0;

  const setRangePreset = (startTs: number, endTs: number) => {
    const s = Math.max(meta.minTimestamp, startTs);
    const e = Math.min(meta.maxTimestamp, endTs);
    onUpdateSettings({ rangeStartTs: s, rangeEndTs: Math.max(s + 3600, e) });
    onJumpToTimestamp(s);
  };

  const totalRemoved =
    meta.sanitization.droppedAbaSpikes + meta.sanitization.droppedTeleportOutliers;

  return (
    <div className="sidebar-wrapper">
      <button
        className="sidebar-toggle-btn glass"
        onClick={onToggleCollapsed}
        title={collapsed ? 'Open Controls' : 'Hide Controls'}
        aria-label={collapsed ? 'Open Controls' : 'Hide Controls'}
      >
        {collapsed ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
      </button>

      <aside className={`sidebar-panel glass ${collapsed ? 'collapsed' : ''}`}>
        {/* 1. Playback & Speed */}
        <section className="section-block">
          <div className="section-header">
            <span className="section-header-left">
              <Gauge size={13} /> Playback
            </span>
            <span className="speed-readout">{formatSpeedRate(isPlaying ? speed : 0)}</span>
          </div>

          <div className="btn-row">
            <button className="icon-btn" onClick={onRestartRange} title="Jump to range start">
              <RotateCcw size={14} />
            </button>
            <button className="icon-btn" onClick={() => onStep(-1)} title="Step backward">
              <Rewind size={14} />
            </button>
            <button
              className={`play-btn ${isPlaying ? 'playing' : ''}`}
              onClick={onTogglePlay}
            >
              {isPlaying ? <Pause size={15} /> : <Play size={15} />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>
            <button className="icon-btn" onClick={() => onStep(1)} title="Step forward">
              <FastForward size={14} />
            </button>
            <button
              className={`icon-btn ${loop ? 'active' : ''}`}
              onClick={onToggleLoop}
              title="Loop selected date range"
            >
              <Repeat size={14} />
            </button>
          </div>

          <div className="speed-grid">
            {SPEED_PRESETS.map((p) => {
              const isActive =
                (p.value === 0 && (!isPlaying || speed === 0)) ||
                (p.value > 0 && isPlaying && Math.abs(speed - p.value) / p.value < 0.05);
              return (
                <button
                  key={p.label}
                  className={`speed-pill ${isActive ? 'active' : ''}`}
                  onClick={() => onChangeSpeed(p.value)}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div className="slider-wrap">
            <div className="slider-label-row">
              <span>Fine Speed (Log)</span>
              <span className="speed-readout">
                {speed > 0 ? `${Math.round(speed).toLocaleString()}x` : 'Paused'}
              </span>
            </div>
            <input
              type="range"
              className="sleek-slider"
              min={0}
              max={6.3}
              step={0.05}
              value={sliderLogVal}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                onChangeSpeed(Math.round(Math.pow(10, v)));
              }}
            />
          </div>
        </section>

        {/* 2. Date Range Selector */}
        <section className="section-block">
          <div className="section-header">
            <span className="section-header-left">
              <Calendar size={13} /> Date Range
            </span>
          </div>

          <div className="preset-row">
            <button
              className="preset-btn"
              onClick={() => setRangePreset(meta.minTimestamp, meta.maxTimestamp)}
            >
              All Time
            </button>
            <button
              className="preset-btn"
              onClick={() =>
                setRangePreset(meta.maxTimestamp - 365 * 86400, meta.maxTimestamp)
              }
            >
              Last Year
            </button>
            <button
              className="preset-btn"
              onClick={() =>
                setRangePreset(meta.maxTimestamp - 30 * 86400, meta.maxTimestamp)
              }
            >
              30 Days
            </button>
            <select
              className="year-select"
              aria-label="Jump to single year"
              value=""
              onChange={(e) => {
                const yr = Number(e.target.value);
                if (!yr) return;
                const s = Date.UTC(yr, 0, 1) / 1000;
                const en = Date.UTC(yr, 11, 31, 23, 59, 59) / 1000;
                setRangePreset(s, en);
              }}
            >
              <option value="">Year…</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>

          <div className="date-grid">
            <div className="date-field">
              <label htmlFor="start-date">From</label>
              <input
                id="start-date"
                type="date"
                className="date-input"
                min={tsToDateInput(meta.minTimestamp)}
                max={tsToDateInput(meta.maxTimestamp)}
                value={tsToDateInput(settings.rangeStartTs)}
                onChange={(e) => {
                  const ts = dateInputToTs(e.target.value, false);
                  if (ts !== null && ts < settings.rangeEndTs) {
                    onUpdateSettings({ rangeStartTs: Math.max(meta.minTimestamp, ts) });
                    if (currentTs < ts) onJumpToTimestamp(ts);
                  }
                }}
              />
            </div>
            <div className="date-field">
              <label htmlFor="end-date">To</label>
              <input
                id="end-date"
                type="date"
                className="date-input"
                min={tsToDateInput(meta.minTimestamp)}
                max={tsToDateInput(meta.maxTimestamp)}
                value={tsToDateInput(settings.rangeEndTs)}
                onChange={(e) => {
                  const ts = dateInputToTs(e.target.value, true);
                  if (ts !== null && ts > settings.rangeStartTs) {
                    onUpdateSettings({ rangeEndTs: Math.min(meta.maxTimestamp, ts) });
                    if (currentTs > ts) onJumpToTimestamp(ts);
                  }
                }}
              />
            </div>
          </div>

          <ActivitySparkline
            monthlyCounts={meta.monthlyCounts}
            rangeStartTs={settings.rangeStartTs}
            rangeEndTs={settings.rangeEndTs}
            currentTs={currentTs}
            onJumpToTimestamp={(ts) => {
              const clamped = Math.max(
                settings.rangeStartTs,
                Math.min(settings.rangeEndTs, ts)
              );
              onJumpToTimestamp(clamped);
            }}
          />
        </section>

        {/* 3. Visual Layers & Heatmap */}
        <section className="section-block">
          <div className="section-header">
            <span className="section-header-left">
              <Flame size={13} /> Visualization
            </span>
          </div>

          <div className="slider-wrap">
            <span className="slider-label-row">
              <span>Layer Mode</span>
            </span>
            <div className="segmented">
              {(['auto', 'both', 'lines', 'heatmap'] as LayerMode[]).map((m) => (
                <button
                  key={m}
                  className={`seg-btn ${settings.layerMode === m ? 'active' : ''}`}
                  onClick={() => onUpdateSettings({ layerMode: m })}
                >
                  {m === 'auto'
                    ? 'Auto'
                    : m === 'both'
                    ? 'Both'
                    : m === 'lines'
                    ? 'Lines'
                    : 'Heat'}
                </button>
              ))}
            </div>
          </div>

          <div className="slider-wrap">
            <span className="slider-label-row">
              <span>Line Trail Window</span>
            </span>
            <div className="segmented">
              {TRAIL_PRESETS.map((tp) => (
                <button
                  key={tp.label}
                  className={`seg-btn ${settings.trailWindowSec === tp.sec ? 'active' : ''}`}
                  onClick={() => onUpdateSettings({ trailWindowSec: tp.sec })}
                >
                  {tp.label}
                </button>
              ))}
            </div>
          </div>

          <div className="slider-wrap">
            <span className="slider-label-row">
              <span>Line Coloring</span>
            </span>
            <div className="segmented">
              {(['recency', 'mode'] as ColorMode[]).map((cm) => (
                <button
                  key={cm}
                  className={`seg-btn ${settings.colorMode === cm ? 'active' : ''}`}
                  onClick={() => onUpdateSettings({ colorMode: cm })}
                >
                  {cm === 'recency' ? 'Recency Glow' : 'Transport Mode'}
                </button>
              ))}
            </div>
          </div>

          {settings.colorMode === 'mode' && (
            <div className="legend-grid">
              <span className="legend-item">
                <span className="legend-swatch" style={{ background: '#38bdf8' }} />
                Driving
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ background: '#34d399' }} />
                Walking
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ background: '#a78bfa' }} />
                Transit
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ background: '#a3e635' }} />
                Cycling
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ background: '#fb923c' }} />
                Flights
              </span>
            </div>
          )}

          <div className="slider-wrap">
            <div className="slider-label-row">
              <span>Heatmap Intensity</span>
              <span className="speed-readout">
                {Math.round(settings.heatmapIntensity * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="sleek-slider"
              min={0.1}
              max={1}
              step={0.05}
              value={settings.heatmapIntensity}
              onChange={(e) =>
                onUpdateSettings({ heatmapIntensity: parseFloat(e.target.value) })
              }
            />
          </div>

          <div
            className="toggle-row"
            onClick={() => onUpdateSettings({ showFlights: !settings.showFlights })}
          >
            <span className="section-header-left">
              <Plane size={13} color="#fb923c" /> Flight Arcs ({meta.flightCount})
            </span>
            <div className={`toggle-switch ${settings.showFlights ? 'on' : ''}`}>
              <div className="toggle-knob" />
            </div>
          </div>

          <div
            className="toggle-row"
            onClick={() => onUpdateSettings({ showDetailMap: !settings.showDetailMap })}
          >
            <span className="section-header-left">
              <MapIcon size={13} color="#34d399" /> Street & Lake Map on Zoom
            </span>
            <div className={`toggle-switch ${settings.showDetailMap ? 'on' : ''}`}>
              <div className="toggle-knob" />
            </div>
          </div>

          {settings.showDetailMap && (
            <div className="slider-wrap">
              <div className="slider-label-row">
                <span>Map Layer Opacity</span>
                <span className="speed-readout">
                  {Math.round(settings.detailMapOpacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                className="sleek-slider"
                min={0.05}
                max={1}
                step={0.05}
                value={settings.detailMapOpacity}
                onChange={(e) =>
                  onUpdateSettings({ detailMapOpacity: parseFloat(e.target.value) })
                }
              />
            </div>
          )}

          <div
            className="toggle-row"
            onClick={() => onUpdateSettings({ followCamera: !settings.followCamera })}
          >
            <span className="section-header-left">
              <Compass size={13} color="#38bdf8" /> Follow Position Camera
            </span>
            <div className={`toggle-switch ${settings.followCamera ? 'on' : ''}`}>
              <div className="toggle-knob" />
            </div>
          </div>

          <button className="icon-btn" onClick={onResetCamera} style={{ width: '100%' }}>
            <Compass size={14} /> Re-center Globe on Current Position
          </button>
        </section>

        {/* 4. Sanitization Summary */}
        <section className="section-block">
          <div className="sanitize-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <ShieldCheck size={14} color="#34d399" />
              <strong>Sanitized Offline Dataset</strong>
            </div>
            {meta.pointCount.toLocaleString()} clean points ·{' '}
            {totalRemoved.toLocaleString()} GPS spikes/teleports filtered ·{' '}
            {meta.flightCount} flights preserved.
          </div>
        </section>
      </aside>
    </div>
  );
};
