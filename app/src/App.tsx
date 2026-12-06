import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Plane } from 'lucide-react';
import {
  findIndexAtTime,
  FlightRecord,
  loadTimelineDataset,
  MODE_LABELS,
  TimelineDataset,
} from './data/timelineData';
import { GlobeCanvas, GlobeSettings } from './globe/GlobeCanvas';
import { ControlSidebar } from './components/ControlSidebar';
import { TimelineScrubber } from './components/TimelineScrubber';

export const App: React.FC = () => {
  const [dataset, setDataset] = useState<TimelineDataset | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(100000); // Default 100,000x (~1.16 days/sec)
  const [loop, setLoop] = useState(false);
  const [displayTs, setDisplayTs] = useState(0);
  const [displayIdx, setDisplayIdx] = useState(0);
  const [resetCameraSignal, setResetCameraSignal] = useState(0);

  const [settings, setSettings] = useState<GlobeSettings>({
    rangeStartTs: 0,
    rangeEndTs: 1,
    trailWindowSec: 0, // Show full history up to current time by default
    layerMode: 'auto',
    colorMode: 'recency',
    heatmapIntensity: 0.65,
    showFlights: true,
    showDetailMap: true,
    detailMapOpacity: 0.55,
    followCamera: false,
  });

  // High-frequency animation refs (avoid 60fps React re-renders)
  const currentTsRef = useRef(0);
  const isPlayingRef = useRef(false);
  const speedRef = useRef(100000);
  const loopRef = useRef(false);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);

  useEffect(() => {
    let cancelled = false;
    loadTimelineDataset()
      .then((ds) => {
        if (cancelled) return;
        setDataset(ds);
        const minTs = ds.meta.minTimestamp;
        const maxTs = ds.meta.maxTimestamp;
        setSettings((prev) => ({
          ...prev,
          rangeStartTs: minTs,
          rangeEndTs: maxTs,
        }));
        // Start with the full dataset visible so the globe glows immediately
        currentTsRef.current = maxTs;
        setDisplayTs(maxTs);
        setDisplayIdx(ds.count - 1);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (!dataset) return;
    if (isPlayingRef.current) {
      isPlayingRef.current = false;
      setIsPlaying(false);
    } else {
      // If at end of range, restart from beginning
      if (currentTsRef.current >= settings.rangeEndTs - 1) {
        currentTsRef.current = settings.rangeStartTs;
        setDisplayTs(settings.rangeStartTs);
      }
      if (speedRef.current <= 0) {
        speedRef.current = 1000;
        setSpeed(1000);
      }
      isPlayingRef.current = true;
      setIsPlaying(true);
    }
  }, [dataset, settings.rangeEndTs, settings.rangeStartTs]);

  const handleChangeSpeed = useCallback(
    (newSpeed: number) => {
      if (newSpeed <= 0) {
        speedRef.current = 0;
        isPlayingRef.current = false;
        setSpeed(0);
        setIsPlaying(false);
      } else {
        speedRef.current = newSpeed;
        setSpeed(newSpeed);
        if (!isPlayingRef.current) {
          if (currentTsRef.current >= settings.rangeEndTs - 1) {
            currentTsRef.current = settings.rangeStartTs;
            setDisplayTs(settings.rangeStartTs);
          }
          isPlayingRef.current = true;
          setIsPlaying(true);
        }
      }
    },
    [settings.rangeEndTs, settings.rangeStartTs]
  );

  const handleJumpToTimestamp = useCallback(
    (ts: number) => {
      currentTsRef.current = ts;
      setDisplayTs(ts);
      if (dataset) {
        setDisplayIdx(Math.max(0, findIndexAtTime(dataset.timestamps, ts)));
      }
    },
    [dataset]
  );

  const handleStep = useCallback(
    (direction: -1 | 1) => {
      const span = Math.max(3600, settings.rangeEndTs - settings.rangeStartTs);
      const stepSec = Math.max(3600, Math.min(7 * 86400, span * 0.02));
      const next = Math.max(
        settings.rangeStartTs,
        Math.min(settings.rangeEndTs, currentTsRef.current + direction * stepSec)
      );
      handleJumpToTimestamp(next);
    },
    [settings.rangeStartTs, settings.rangeEndTs, handleJumpToTimestamp]
  );

  const handleRestartRange = useCallback(() => {
    handleJumpToTimestamp(settings.rangeStartTs);
  }, [settings.rangeStartTs, handleJumpToTimestamp]);

  const handleUpdateSettings = useCallback((patch: Partial<GlobeSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleTimeTick = useCallback((ts: number, pointIdx: number, playing: boolean) => {
    setDisplayTs(ts);
    setDisplayIdx(pointIdx);
    setIsPlaying((prev) => (prev !== playing ? playing : prev));
  }, []);

  // Keyboard shortcuts: Space (Play/Pause), Left/Right arrows (Step)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        handleStep(-1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        handleStep(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay, handleStep]);

  // Compute live telemetry for HUD
  const telemetry = useMemo(() => {
    if (!dataset) {
      return {
        dateStr: '—',
        timeStr: '—',
        modeLabel: '—',
        locationLabel: '',
        isFlying: false,
        groundKm: 0,
        flightsInRange: 0,
      };
    }

    const d = new Date(displayTs * 1000);
    const dateStr = d.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      timeZone: 'UTC',
    });
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    const timeStr = `${hh}:${mm}:${ss} UTC`;

    const startIdx = Math.max(0, findIndexAtTime(dataset.timestamps, settings.rangeStartTs));
    const curIdx = Math.min(dataset.count - 1, Math.max(startIdx, displayIdx));
    const groundKm = Math.max(0, dataset.cumulativeKm[curIdx] - dataset.cumulativeKm[startIdx]);

    let activeFlight: FlightRecord | null = null;
    let flightsInRange = 0;
    for (const fl of dataset.meta.flights) {
      if (fl.startTs >= settings.rangeStartTs && fl.startTs <= displayTs) {
        flightsInRange++;
      }
      if (displayTs >= fl.startTs && displayTs <= fl.endTs) {
        activeFlight = fl;
      }
    }

    const modeCode = dataset.modes[curIdx] ?? 0;
    const modeLabel = activeFlight ? 'Flying' : MODE_LABELS[modeCode] ?? 'GPS';

    let locationLabel = '';
    if (activeFlight) {
      if (activeFlight.startPlace && activeFlight.endPlace) {
        locationLabel = `${activeFlight.startPlace} → ${activeFlight.endPlace}`;
      } else {
        locationLabel = `${Math.round(activeFlight.distanceKm).toLocaleString()} km flight`;
      }
    } else {
      const pIdx = dataset.placeIndices[curIdx] ?? 0;
      locationLabel = dataset.meta.places?.[pIdx] || '';
    }

    return {
      dateStr,
      timeStr,
      modeLabel,
      locationLabel,
      isFlying: activeFlight !== null,
      groundKm,
      flightsInRange,
    };
  }, [dataset, displayTs, displayIdx, settings.rangeStartTs]);

  if (error) {
    return (
      <div className="status-screen">
        <div className="status-title">Could not load Timeline data</div>
        <div className="status-sub">{error}</div>
      </div>
    );
  }

  if (!dataset) {
    return (
      <div className="status-screen">
        <div className="spinner" />
        <div className="status-title">Loading 3D Timeline Globe</div>
        <div className="status-sub">Decoding sanitized location history…</div>
      </div>
    );
  }

  return (
    <div className="app-root">
      <GlobeCanvas
        dataset={dataset}
        currentTsRef={currentTsRef}
        isPlayingRef={isPlayingRef}
        speedRef={speedRef}
        loopRef={loopRef}
        settings={settings}
        onTimeTick={handleTimeTick}
        resetCameraSignal={resetCameraSignal}
      />

      {/* Top-Left Telemetry HUD */}
      <header className="telemetry-hud glass">
        <div className="hud-brand">
          <span className={`hud-dot ${isPlaying ? 'playing' : ''}`} />
          <span className="hud-title">Timeline Globe</span>
          <span className="mode-badge" style={{ marginLeft: 'auto' }}>
            {telemetry.modeLabel}
          </span>
        </div>
        <div className="hud-datetime">{telemetry.dateStr}</div>
        <div className="hud-time-sub">{telemetry.timeStr}</div>
        {telemetry.locationLabel && (
          <div className="hud-location">
            {telemetry.isFlying ? (
              <Plane size={12} color="#fb923c" />
            ) : (
              <MapPin size={12} color="#38bdf8" />
            )}
            <span>{telemetry.locationLabel}</span>
          </div>
        )}
        <div className="hud-metrics">
          <div className="metric-item">
            <span className="metric-label">Ground Distance</span>
            <span className="metric-value">
              {Math.round(telemetry.groundKm).toLocaleString()} km
            </span>
          </div>
          <div className="metric-item">
            <span className="metric-label">Flights</span>
            <span className="metric-value">{telemetry.flightsInRange}</span>
          </div>
        </div>
      </header>

      {/* Right-Side Collapsible Control Panel */}
      <ControlSidebar
        meta={dataset.meta}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((c) => !c)}
        isPlaying={isPlaying}
        onTogglePlay={handleTogglePlay}
        speed={speed}
        onChangeSpeed={handleChangeSpeed}
        loop={loop}
        onToggleLoop={() => setLoop((l) => !l)}
        currentTs={displayTs}
        onStep={handleStep}
        onRestartRange={handleRestartRange}
        onJumpToTimestamp={handleJumpToTimestamp}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onResetCamera={() => setResetCameraSignal((n) => n + 1)}
      />

      {/* Bottom Timeline Scrubber */}
      <TimelineScrubber
        rangeStartTs={settings.rangeStartTs}
        rangeEndTs={settings.rangeEndTs}
        currentTs={displayTs}
        isPlaying={isPlaying}
        onTogglePlay={handleTogglePlay}
        onScrub={handleJumpToTimestamp}
      />
    </div>
  );
};
