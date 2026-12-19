import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { EngineSettings } from '../types.ts';
import { formatSpeed } from '../utils/format.ts';

interface SettingsModalProps {
  open: boolean;
  settings: EngineSettings;
  onUpdate: (patch: Partial<EngineSettings>) => void;
  onClose: () => void;
}

export function SettingsModal({ open, settings, onUpdate, onClose }: SettingsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const limitKb = settings.speedLimitBps > 0 ? Math.round(settings.speedLimitBps / 1024) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Engine settings"
    >
      <div
        className="animate-modal-in w-full max-w-md overflow-hidden rounded-xl border border-white/[0.12] bg-[#141A24] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <h2 className="font-display text-[15px] font-semibold tracking-tight text-slate-100">
            Engine Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-md p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 px-5 py-5 text-[13px]">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="setting-concurrent" className="font-medium text-slate-200">
                Max concurrent downloads
              </label>
              <span className="font-mono tabular-nums text-[#7DD3FC]">
                {settings.maxConcurrentDownloads}
              </span>
            </div>
            <input
              id="setting-concurrent"
              type="range"
              min={1}
              max={6}
              value={settings.maxConcurrentDownloads}
              onChange={(e) => onUpdate({ maxConcurrentDownloads: Number(e.target.value) })}
              className="console-slider w-full"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="setting-threads" className="font-medium text-slate-200">
                Default threads per download
              </label>
              <span className="font-mono tabular-nums text-[#7DD3FC]">
                {settings.defaultThreads}
              </span>
            </div>
            <input
              id="setting-threads"
              type="range"
              min={1}
              max={16}
              value={settings.defaultThreads}
              onChange={(e) => onUpdate({ defaultThreads: Number(e.target.value) })}
              className="console-slider w-full"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="setting-speed-cap" className="font-medium text-slate-200">
                Global speed cap (KB/s)
              </label>
              <span className="font-mono tabular-nums text-slate-300">
                {settings.speedLimitBps === 0 ? 'Unlimited' : formatSpeed(settings.speedLimitBps)}
              </span>
            </div>
            <input
              id="setting-speed-cap"
              type="number"
              min={0}
              step={128}
              value={limitKb}
              onChange={(e) => {
                const kb = Number.parseFloat(e.target.value);
                onUpdate({
                  speedLimitBps: Number.isFinite(kb) && kb > 0 ? Math.round(kb * 1024) : 0,
                });
              }}
              className="w-full rounded-md border border-white/[0.1] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-slate-100 focus:border-[#38BDF8]/60 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">Set to 0 for unlimited throughput.</p>
          </div>

          <div className="space-y-3 border-t border-white/[0.08] pt-4">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <div>
                <div className="font-medium text-slate-200">Start immediately when adding</div>
                <div className="text-[11px] text-slate-500">
                  Respects the concurrent download limit.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.autoStartOnAdd}
                onChange={(e) => onUpdate({ autoStartOnAdd: e.target.checked })}
                className="h-4 w-4 accent-[#38BDF8]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-3">
              <div>
                <div className="font-medium text-slate-200">Auto-verify SHA-256 on completion</div>
                <div className="text-[11px] text-slate-500">
                  Runs when an expected checksum is supplied.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.autoVerifyChecksum}
                onChange={(e) => onUpdate({ autoVerifyChecksum: e.target.checked })}
                className="h-4 w-4 accent-[#38BDF8]"
              />
            </label>
          </div>
        </div>

        <div className="flex justify-end border-t border-white/[0.08] bg-[#10151D] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#38BDF8] px-4 py-1.5 text-xs font-semibold text-[#0B0E14] hover:bg-[#7DD3FC]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
