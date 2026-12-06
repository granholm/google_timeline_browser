import React from 'react';
import { Pause, Play } from 'lucide-react';

interface TimelineScrubberProps {
  rangeStartTs: number;
  rangeEndTs: number;
  currentTs: number;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onScrub: (ts: number) => void;
}

function fmtShortDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function fmtCurrent(ts: number): string {
  const d = new Date(ts * 1000);
  const datePart = d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${datePart}  ${hh}:${mm} UTC`;
}

export const TimelineScrubber: React.FC<TimelineScrubberProps> = ({
  rangeStartTs,
  rangeEndTs,
  currentTs,
  isPlaying,
  onTogglePlay,
  onScrub,
}) => {
  const span = Math.max(1, rangeEndTs - rangeStartTs);
  const pct = Math.min(100, Math.max(0, ((currentTs - rangeStartTs) / span) * 100));

  return (
    <div className="scrubber-bar glass">
      <button
        className="scrubber-play-mini"
        onClick={onTogglePlay}
        title={isPlaying ? 'Pause' : 'Play'}
        aria-label={isPlaying ? 'Pause' : 'Play'}
      >
        {isPlaying ? <Pause size={15} /> : <Play size={15} />}
      </button>

      <div className="scrubber-track-wrap">
        <input
          type="range"
          className="sleek-slider"
          aria-label="Timeline scrubber"
          min={rangeStartTs}
          max={rangeEndTs}
          step={Math.max(1, Math.floor(span / 4000))}
          value={Math.min(rangeEndTs, Math.max(rangeStartTs, currentTs))}
          onChange={(e) => onScrub(Number(e.target.value))}
        />
        <div className="scrubber-labels">
          <span>{fmtShortDate(rangeStartTs)}</span>
          <span className="scrubber-current">
            {fmtCurrent(currentTs)} ({pct.toFixed(1)}%)
          </span>
          <span>{fmtShortDate(rangeEndTs)}</span>
        </div>
      </div>
    </div>
  );
};
