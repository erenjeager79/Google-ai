import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Gauge,
  HardDrive,
  Layers,
  Minus,
  Pause,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { EngineSettings, FilterView, StorageStats } from '../types.ts';
import { formatBytes, formatSpeed } from '../utils/format.ts';

interface SidebarProps {
  activeFilter: FilterView;
  onSelectFilter: (filter: FilterView) => void;
  counts: Record<FilterView, number>;
  settings: EngineSettings;
  onUpdateSettings: (patch: Partial<EngineSettings>) => void;
  storage: StorageStats;
  aggregateSpeedBps: number;
  hasCachedCompleted: boolean;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onClearCompletedCache: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const SPEED_PRESETS: Array<{ label: string; bps: number }> = [
  { label: 'Max', bps: 0 },
  { label: '512K', bps: 512 * 1024 },
  { label: '1M', bps: 1024 * 1024 },
  { label: '5M', bps: 5 * 1024 * 1024 },
  { label: '10M', bps: 10 * 1024 * 1024 },
  { label: '25M', bps: 25 * 1024 * 1024 },
];

const NAV_ITEMS: Array<{ id: FilterView; label: string; icon: typeof Layers }> = [
  { id: 'all', label: 'All Downloads', icon: Layers },
  { id: 'downloading', label: 'Downloading', icon: Download },
  { id: 'queued', label: 'Queued', icon: Clock },
  { id: 'paused', label: 'Paused', icon: Pause },
  { id: 'completed', label: 'Completed', icon: CheckCircle2 },
  { id: 'error', label: 'Failed', icon: AlertCircle },
];

export function Sidebar({
  activeFilter,
  onSelectFilter,
  counts,
  settings,
  onUpdateSettings,
  storage,
  aggregateSpeedBps,
  hasCachedCompleted,
  onPauseAll,
  onResumeAll,
  onClearCompletedCache,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [customKbps, setCustomKbps] = useState('');

  const storagePercent =
    storage.available && storage.quotaBytes > 0
      ? Math.min(100, (storage.usageBytes / storage.quotaBytes) * 100)
      : 0;

  const applyCustomLimit = () => {
    const val = Number.parseFloat(customKbps);
    if (!Number.isFinite(val) || val <= 0) {
      onUpdateSettings({ speedLimitBps: 0 });
      setCustomKbps('');
      return;
    }
    onUpdateSettings({ speedLimitBps: Math.round(val * 1024) });
    setCustomKbps('');
  };

  const content = (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-white/[0.08] bg-[#11161F]">
      {/* Mobile drawer close row */}
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3 lg:hidden">
        <span className="font-display text-sm font-semibold tracking-tight text-slate-100">
          Queue
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="rounded-md p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Queue Filter Views */}
      <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="Download filters">
        <div className="mb-2 px-2.5 text-[11px] font-medium text-slate-400">Views</div>
        <div className="space-y-0.5">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeFilter === id;
            const count = counts[id];
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onSelectFilter(id);
                  onCloseMobile();
                }}
                className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${
                  active
                    ? 'bg-[#38BDF8]/[0.12] text-[#F8FAFC]'
                    : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? 'text-[#38BDF8]' : 'text-slate-500'
                    }`}
                  />
                  <span>{label}</span>
                </span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    active ? 'text-[#7DD3FC]' : 'text-slate-500'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Queue Actions */}
        <div className="mt-6 grid grid-cols-2 gap-1.5 px-1">
          <button
            type="button"
            onClick={onResumeAll}
            className="flex items-center justify-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.02] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-white/[0.16] hover:bg-white/[0.05] hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            <Play className="h-3 w-3" />
            Resume
          </button>
          <button
            type="button"
            onClick={onPauseAll}
            className="flex items-center justify-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.02] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-white/[0.16] hover:bg-white/[0.05] hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            <Pause className="h-3 w-3" />
            Pause
          </button>
        </div>

        {/* Divider */}
        <div className="my-5 border-t border-white/[0.07]" />

        {/* Bandwidth Limiter */}
        <div className="px-1">
          <div className="mb-2 flex items-center justify-between px-1.5">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
              <Gauge className="h-3.5 w-3.5 text-slate-500" />
              Speed Limit
            </span>
            <span className="font-mono text-[11px] tabular-nums text-slate-300">
              {settings.speedLimitBps === 0 ? 'Unlimited' : formatSpeed(settings.speedLimitBps)}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {SPEED_PRESETS.map((preset) => {
              const selected = settings.speedLimitBps === preset.bps;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => onUpdateSettings({ speedLimitBps: preset.bps })}
                  className={`rounded-md border px-2 py-1 font-mono text-[11px] tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                    selected
                      ? 'border-[#38BDF8]/50 bg-[#38BDF8]/[0.14] text-[#7DD3FC]'
                      : 'border-white/[0.07] bg-white/[0.02] text-slate-400 hover:border-white/[0.14] hover:text-slate-200'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="mt-2 flex items-center gap-1">
            <input
              type="number"
              min={16}
              step={64}
              value={customKbps}
              onChange={(e) => setCustomKbps(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyCustomLimit();
              }}
              placeholder="Custom KB/s"
              aria-label="Custom speed limit in KB per second"
              className="w-full rounded-md border border-white/[0.08] bg-[#0B0E14] px-2.5 py-1.5 font-mono text-[11px] text-slate-200 placeholder:text-slate-600 focus:border-[#38BDF8]/50 focus:outline-none"
            />
            <button
              type="button"
              onClick={applyCustomLimit}
              className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white whitespace-nowrap shrink-0"
            >
              Set
            </button>
          </div>
        </div>

        {/* Scheduler Steppers */}
        <div className="mt-5 space-y-2.5 px-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-slate-400">Concurrent</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Decrease max concurrent downloads"
                onClick={() =>
                  onUpdateSettings({
                    maxConcurrentDownloads: Math.max(1, settings.maxConcurrentDownloads - 1),
                  })
                }
                className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.08] bg-white/[0.02] text-slate-300 hover:bg-white/[0.07]"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-6 text-center font-mono text-xs tabular-nums text-slate-100">
                {settings.maxConcurrentDownloads}
              </span>
              <button
                type="button"
                aria-label="Increase max concurrent downloads"
                onClick={() =>
                  onUpdateSettings({
                    maxConcurrentDownloads: Math.min(6, settings.maxConcurrentDownloads + 1),
                  })
                }
                className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.08] bg-white/[0.02] text-slate-300 hover:bg-white/[0.07]"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-[12px] text-slate-400">Default threads</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Decrease default threads"
                onClick={() =>
                  onUpdateSettings({
                    defaultThreads: Math.max(1, settings.defaultThreads - 1),
                  })
                }
                className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.08] bg-white/[0.02] text-slate-300 hover:bg-white/[0.07]"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-6 text-center font-mono text-xs tabular-nums text-slate-100">
                {settings.defaultThreads}
              </span>
              <button
                type="button"
                aria-label="Increase default threads"
                onClick={() =>
                  onUpdateSettings({
                    defaultThreads: Math.min(16, settings.defaultThreads + 1),
                  })
                }
                className="flex h-6 w-6 items-center justify-center rounded border border-white/[0.08] bg-white/[0.02] text-slate-300 hover:bg-white/[0.07]"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      </nav>

      {/* Bottom Live Throughput & Browser Storage Summary */}
      <div className="border-t border-white/[0.08] px-4 py-3.5">
        <div className="mb-3 flex items-baseline justify-between">
          <span className="text-[11px] font-medium text-slate-400">Total rate</span>
          <span className="font-mono text-sm font-medium tabular-nums text-[#38BDF8]">
            {formatSpeed(aggregateSpeedBps)}
          </span>
        </div>

        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span className="flex items-center gap-1.5">
            <HardDrive className="h-3 w-3 text-slate-500" />
            Browser cache
          </span>
          <span className="font-mono tabular-nums text-slate-300">
            {storage.available ? formatBytes(storage.usageBytes) : '—'}
          </span>
        </div>

        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className="h-full bg-[#38BDF8]/70 transition-[width] duration-300"
            style={{ width: `${Math.max(storage.usageBytes > 0 ? 2 : 0, storagePercent)}%` }}
          />
        </div>

        {storage.available && storage.quotaBytes > 0 && (
          <div className="mt-1 font-mono text-[10px] tabular-nums text-slate-500">
            {formatBytes(storage.usageBytes)} / {formatBytes(storage.quotaBytes)} available
          </div>
        )}

        {hasCachedCompleted && (
          <button
            type="button"
            onClick={onClearCompletedCache}
            className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.02] px-2.5 py-1.5 text-[11px] font-medium text-slate-400 transition-colors hover:border-white/[0.16] hover:text-slate-200 whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3 w-3" />
            Clear completed cache
          </button>
        )}
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden h-full lg:block">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
