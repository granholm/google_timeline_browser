import React, { useMemo } from 'react';
import { MonthlyCount } from '../data/timelineData';

interface ActivitySparklineProps {
  monthlyCounts: MonthlyCount[];
  rangeStartTs: number;
  rangeEndTs: number;
  currentTs: number;
  onJumpToTimestamp: (ts: number) => void;
}

function monthToTs(ym: string): number {
  const [y, m] = ym.split('-').map(Number);
  return Date.UTC(y, (m || 1) - 1, 15) / 1000;
}

export const ActivitySparkline: React.FC<ActivitySparklineProps> = ({
  monthlyCounts,
  rangeStartTs,
  rangeEndTs,
  currentTs,
  onJumpToTimestamp,
}) => {
  const { maxVal, bars } = useMemo(() => {
    let maxV = 1;
    const mapped = monthlyCounts.map((item) => {
      if (item.count > maxV) maxV = item.count;
      return { ...item, ts: monthToTs(item.month) };
    });
    return { maxVal: maxV, bars: mapped };
  }, [monthlyCounts]);

  if (bars.length === 0) return null;

  const firstTs = bars[0].ts;
  const lastTs = bars[bars.length - 1].ts;
  const span = Math.max(1, lastTs - firstTs);
  const playheadPct = Math.min(100, Math.max(0, ((currentTs - firstTs) / span) * 100));

  return (
    <div className="sparkline-box" title="Click any bar to jump to that month">
      <svg
        className="sparkline-svg"
        viewBox={`0 0 ${bars.length} 44`}
        preserveAspectRatio="none"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          const idx = Math.min(bars.length - 1, Math.floor(ratio * bars.length));
          onJumpToTimestamp(bars[idx].ts);
        }}
      >
        {bars.map((b, i) => {
          const h = Math.max(2, (Math.log1p(b.count) / Math.log1p(maxVal)) * 40);
          const inRange = b.ts >= rangeStartTs - 15 * 86400 && b.ts <= rangeEndTs + 15 * 86400;
          const passed = inRange && b.ts <= currentTs;
          const fill = passed
            ? '#38bdf8'
            : inRange
            ? 'rgba(56, 189, 248, 0.36)'
            : 'rgba(148, 163, 184, 0.14)';
          return (
            <rect
              key={b.month}
              x={i + 0.12}
              y={44 - h}
              width={0.76}
              height={h}
              fill={fill}
              rx={0.2}
            />
          );
        })}
        <line
          x1={(playheadPct / 100) * bars.length}
          y1={0}
          x2={(playheadPct / 100) * bars.length}
          y2={44}
          stroke="#fb923c"
          strokeWidth={Math.max(0.8, bars.length * 0.008)}
        />
      </svg>
      <div className="sparkline-axis">
        <span>{bars[0].month.slice(0, 4)}</span>
        <span>Activity Density</span>
        <span>{bars[bars.length - 1].month.slice(0, 4)}</span>
      </div>
    </div>
  );
};
