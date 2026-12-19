import { formatSpeed } from '../utils/format.ts';

interface SpeedChartProps {
  samples: number[];
  currentBps: number;
  limitBps: number;
}

export function SpeedChart({ samples, currentBps, limitBps }: SpeedChartProps) {
  const width = 640;
  const height = 112;
  const padTop = 10;
  const padBottom = 18;
  const innerH = height - padTop - padBottom;

  const series = samples.length > 0 ? samples : [0];
  const maxSample = Math.max(...series, currentBps, limitBps > 0 ? limitBps * 1.1 : 0, 1024);
  const avgBps =
    series.length > 0 ? series.reduce((sum, v) => sum + v, 0) / series.length : 0;
  const peakBps = Math.max(...series, 0);

  const stepX = series.length > 1 ? width / (Math.max(series.length, 2) - 1) : width;

  const points = series.map((val, idx) => {
    const x = series.length > 1 ? idx * stepX : width;
    const ratio = Math.min(1, Math.max(0, val / maxSample));
    const y = padTop + innerH - ratio * innerH;
    return { x, y };
  });

  const linePath =
    points.length > 1
      ? points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
      : `M 0 ${(padTop + innerH).toFixed(1)} L ${width} ${points[0].y.toFixed(1)}`;

  const areaPath =
    points.length > 1
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + innerH).toFixed(1)} L 0 ${(padTop + innerH).toFixed(1)} Z`
      : `M 0 ${(padTop + innerH).toFixed(1)} L ${width} ${(padTop + innerH).toFixed(1)} Z`;

  const limitY =
    limitBps > 0 ? padTop + innerH - Math.min(1, limitBps / maxSample) * innerH : null;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-6 text-xs">
        <div>
          <span className="text-slate-500">Current</span>
          <span className="ml-2 font-mono tabular-nums text-[#38BDF8]">
            {formatSpeed(currentBps)}
          </span>
        </div>
        <div>
          <span className="text-slate-500">Average</span>
          <span className="ml-2 font-mono tabular-nums text-slate-200">
            {formatSpeed(avgBps)}
          </span>
        </div>
        <div>
          <span className="text-slate-500">Peak</span>
          <span className="ml-2 font-mono tabular-nums text-slate-200">
            {formatSpeed(peakBps)}
          </span>
        </div>
        {limitBps > 0 && (
          <div>
            <span className="text-slate-500">Cap</span>
            <span className="ml-2 font-mono tabular-nums text-amber-300">
              {formatSpeed(limitBps)}
            </span>
          </div>
        )}
      </div>

      <div className="overflow-hidden rounded-md border border-white/[0.07] bg-[#0B0E14] px-3 pt-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-[112px] w-full"
          preserveAspectRatio="none"
          aria-label="Rolling 60-second download speed chart"
        >
          <defs>
            <linearGradient id="conduit-speed-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Subtle horizontal grid */}
          {[0.25, 0.5, 0.75, 1].map((t) => {
            const y = padTop + innerH - t * innerH;
            return (
              <line
                key={t}
                x1="0"
                y1={y}
                x2={width}
                y2={y}
                stroke="rgba(255,255,255,0.05)"
                strokeWidth="1"
              />
            );
          })}

          {limitY !== null && (
            <line
              x1="0"
              y1={limitY}
              x2={width}
              y2={limitY}
              stroke="rgba(245,158,11,0.55)"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
          )}

          <path d={areaPath} fill="url(#conduit-speed-grad)" />
          <path d={linePath} fill="none" stroke="#38BDF8" strokeWidth="1.75" />
        </svg>
        <div className="flex items-center justify-between pb-1.5 font-mono text-[10px] tabular-nums text-slate-500">
          <span>-60s</span>
          <span>scale: {formatSpeed(maxSample)}</span>
          <span>now</span>
        </div>
      </div>
    </div>
  );
}
