import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileDown,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  ShieldCheck,
  ShieldX,
  X,
} from 'lucide-react';
import type { DownloadTask, SegmentRecord } from '../types.ts';
import {
  formatBitrate,
  formatByteOffset,
  formatBytes,
  formatDuration,
  formatSpeed,
  normalizeExpectedHash,
} from '../utils/format.ts';
import { SpeedChart } from './SpeedChart.tsx';

type InspectorTab = 'segments' | 'throughput' | 'details';

interface SegmentInspectorProps {
  task: DownloadTask;
  segments: SegmentRecord[];
  speedLimitBps: number;
  onClose: () => void;
  onUpdateThreads: (taskId: string, threads: number) => void;
  onVerifyChecksum: (taskId: string, expected: string | null) => void;
  onSaveExpectedHash: (taskId: string, expected: string | null) => void;
  onRestart: (taskId: string) => void;
  onSaveAgain: (taskId: string) => void;
  onCopyText: (label: string, text: string) => void;
}

export function SegmentInspector({
  task,
  segments,
  speedLimitBps,
  onClose,
  onUpdateThreads,
  onVerifyChecksum,
  onSaveExpectedHash,
  onRestart,
  onSaveAgain,
  onCopyText,
}: SegmentInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('segments');
  const [hashInput, setHashInput] = useState(task.expectedSha256 || '');
  const [hashError, setHashError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    setHashInput(task.expectedSha256 || '');
    setHashError(null);
  }, [task.id, task.expectedSha256]);

  const canAdjustThreads =
    (task.status === 'queued' || task.status === 'paused') &&
    (task.type === 'hls' || (task.acceptRanges && task.downloadedBytes === 0 && task.totalBytes !== null));

  const handleCopyUrl = () => {
    onCopyText('URL', task.finalUrl);
    setCopiedUrl(true);
    window.setTimeout(() => setCopiedUrl(false), 1500);
  };

  const handleVerify = () => {
    const trimmed = hashInput.trim();
    if (trimmed) {
      const normalized = normalizeExpectedHash(trimmed);
      if (!normalized) {
        setHashError('Expected SHA-256 hash must be exactly 64 hexadecimal characters.');
        return;
      }
      setHashError(null);
      onVerifyChecksum(task.id, normalized);
    } else {
      setHashError(null);
      onVerifyChecksum(task.id, null);
    }
  };

  const handleHashBlur = () => {
    const trimmed = hashInput.trim();
    if (!trimmed) {
      setHashError(null);
      if (task.expectedSha256) onSaveExpectedHash(task.id, null);
      return;
    }
    const normalized = normalizeExpectedHash(trimmed);
    if (!normalized) {
      setHashError('Enter a 64-character hex SHA-256 hash.');
      return;
    }
    setHashError(null);
    if (normalized !== task.expectedSha256) {
      onSaveExpectedHash(task.id, normalized);
    }
  };

  const completedCount = segments.filter((s) => s.status === 'completed').length;
  const activeCount = segments.filter((s) => s.status === 'active').length;
  const errorCount = segments.filter((s) => s.status === 'error').length;

  return (
    <section
      aria-label="Segment inspector"
      className="flex h-[296px] shrink-0 flex-col border-t border-white/[0.1] bg-[#11161F]"
    >
      {/* Inspector Top Bar */}
      <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] px-5 py-2">
        <div className="flex min-w-0 items-center gap-4">
          <div className="flex items-center gap-0.5 rounded-md bg-[#0B0E14] p-0.5">
            {(
              [
                { id: 'segments', label: task.type === 'hls' ? 'Segments' : 'Threads' },
                { id: 'throughput', label: 'Throughput' },
                { id: 'details', label: 'Details & Integrity' },
              ] as Array<{ id: InspectorTab; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`rounded px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  tab === item.id
                    ? 'bg-[#1A2130] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <span className="hidden truncate text-[12px] text-slate-400 sm:inline" title={task.filename}>
            {task.filename}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {task.type === 'http' && canAdjustThreads && (
            <div className="hidden items-center gap-1.5 text-[11px] text-slate-400 md:flex">
              <span>Threads</span>
              <button
                type="button"
                aria-label="Decrease task threads"
                onClick={() => onUpdateThreads(task.id, Math.max(1, task.threadCount - 1))}
                className="flex h-5 w-5 items-center justify-center rounded border border-white/[0.08] bg-white/[0.02] text-slate-300 hover:bg-white/[0.07]"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="w-5 text-center font-mono tabular-nums text-slate-100">
                {task.threadCount}
              </span>
              <button
                type="button"
                aria-label="Increase task threads"
                onClick={() => onUpdateThreads(task.id, Math.min(16, task.threadCount + 1))}
                className="flex h-5 w-5 items-center justify-center rounded border border-white/[0.08] bg-white/[0.02] text-slate-300 hover:bg-white/[0.07]"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          )}

          {task.status === 'completed' && task.hasCachedData && (
            <button
              type="button"
              onClick={() => onSaveAgain(task.id)}
              className="flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/[0.08] whitespace-nowrap shrink-0"
            >
              <FileDown className="h-3 w-3" />
              Save Again
            </button>
          )}

          <button
            type="button"
            onClick={() => onRestart(task.id)}
            className="flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/[0.08] hover:text-white whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3 w-3" />
            Restart
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded p-1 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Warning / Error Banner if present */}
      {(task.errorMessage || task.warningMessage) && (
        <div
          className={`flex items-center gap-2 border-b px-5 py-1.5 text-[12px] ${
            task.errorMessage
              ? 'border-rose-500/20 bg-rose-500/[0.08] text-rose-300'
              : 'border-amber-500/20 bg-amber-500/[0.06] text-amber-300'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{task.errorMessage || task.warningMessage}</span>
        </div>
      )}

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto px-5 py-3.5">
        {tab === 'segments' && (
          <div className="space-y-3">
            {/* Summary line + visual map strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <div className="flex items-center gap-2">
                <span className="font-mono tabular-nums text-slate-200">
                  {completedCount}/{segments.length} complete
                </span>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span className="font-mono tabular-nums text-[#38BDF8]">
                  {activeCount} active
                </span>
                {errorCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-rose-400">
                      {errorCount} failed
                    </span>
                  </>
                )}
              </div>
              <span className="font-mono tabular-nums text-slate-500">
                {task.type === 'hls' && task.hlsMeta
                  ? `${formatDuration(task.hlsMeta.totalDuration)} · ${task.hlsMeta.containerExt.toUpperCase()}${
                      task.hlsMeta.resolution ? ` · ${task.hlsMeta.resolution}` : ''
                    }`
                  : task.acceptRanges
                    ? 'Byte-range parallel splitting enabled'
                    : 'Single sequential stream'}
              </span>
            </div>

            {/* Aggregate Segment Map Bar */}
            <div className="flex h-3 w-full gap-px overflow-hidden rounded bg-[#0B0E14] p-px">
              {segments.map((seg) => {
                const pct =
                  seg.status === 'completed'
                    ? 100
                    : seg.totalBytes && seg.totalBytes > 0
                      ? Math.min(100, (seg.downloadedBytes / seg.totalBytes) * 100)
                      : seg.status === 'active'
                        ? 35
                        : 0;
                const fill =
                  seg.status === 'completed'
                    ? 'bg-emerald-500'
                    : seg.status === 'error'
                      ? 'bg-rose-500'
                      : seg.status === 'paused'
                        ? 'bg-amber-400/80'
                        : 'bg-[#38BDF8]';

                return (
                  <div
                    key={seg.id}
                    className="h-full flex-1 overflow-hidden bg-white/[0.06]"
                    title={`Segment ${seg.index + 1}: ${seg.status} (${formatBytes(seg.downloadedBytes)}${
                      seg.totalBytes ? ` / ${formatBytes(seg.totalBytes)}` : ''
                    })`}
                  >
                    <div
                      className={`h-full transition-[width] duration-150 ${fill}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                );
              })}
            </div>

            {/* Per-Thread / Per-Segment Grid */}
            <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
              {segments.slice(0, task.type === 'hls' ? 48 : segments.length).map((seg) => {
                const pct =
                  seg.status === 'completed'
                    ? 100
                    : seg.totalBytes && seg.totalBytes > 0
                      ? Math.min(100, (seg.downloadedBytes / seg.totalBytes) * 100)
                      : 0;

                const statusText =
                  seg.status === 'active'
                    ? formatSpeed(seg.speedBps)
                    : seg.status === 'completed'
                      ? 'Done'
                      : seg.status === 'paused'
                        ? 'Paused'
                        : seg.status === 'error'
                          ? 'Error'
                          : 'Waiting';

                const fillColor =
                  seg.status === 'completed'
                    ? 'bg-emerald-500/90'
                    : seg.status === 'error'
                      ? 'bg-rose-500'
                      : seg.status === 'paused'
                        ? 'bg-amber-400/80'
                        : 'bg-[#38BDF8]';

                return (
                  <div key={seg.id} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="w-8 shrink-0 text-slate-400">
                          {seg.isInitMap ? 'INIT' : task.type === 'hls' ? `#${seg.index + 1}` : `T${seg.index + 1}`}
                        </span>
                        <span className="truncate text-slate-500">
                          {task.type === 'hls'
                            ? seg.duration
                              ? `${seg.duration.toFixed(1)}s`
                              : 'Map'
                            : seg.endByte !== null
                              ? `${formatByteOffset(seg.startByte)} – ${formatByteOffset(seg.endByte)}`
                              : `${formatBytes(seg.downloadedBytes)}`}
                        </span>
                        {seg.retries > 0 && (
                          <span className="shrink-0 text-amber-400">r{seg.retries}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="text-slate-400">{pct.toFixed(0)}%</span>
                        <span
                          className={`w-16 text-right ${
                            seg.status === 'active'
                              ? 'text-[#7DD3FC]'
                              : seg.status === 'completed'
                                ? 'text-emerald-400'
                                : seg.status === 'error'
                                  ? 'text-rose-400'
                                  : seg.status === 'paused'
                                    ? 'text-amber-300'
                                    : 'text-slate-500'
                          }`}
                        >
                          {statusText}
                        </span>
                      </div>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className={`h-full transition-[width] duration-150 ${fillColor}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {task.type === 'hls' && segments.length > 48 && (
              <p className="text-[11px] text-slate-500">
                Showing the first 48 of {segments.length} segments in detail; the strip above tracks all segments.
              </p>
            )}
          </div>
        )}

        {tab === 'throughput' && (
          <SpeedChart
            samples={task.speedHistory}
            currentBps={task.speedBps}
            limitBps={speedLimitBps}
          />
        )}

        {tab === 'details' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Metadata Table */}
            <dl className="grid grid-cols-[120px_1fr] gap-x-4 gap-y-2 text-[12px]">
              <dt className="text-slate-500">Resolved URL</dt>
              <dd className="flex min-w-0 items-center gap-2">
                <span className="truncate font-mono text-[11px] text-slate-300" title={task.finalUrl}>
                  {task.finalUrl}
                </span>
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  aria-label="Copy resolved URL"
                  className="shrink-0 rounded p-1 text-slate-500 hover:bg-white/[0.06] hover:text-slate-200"
                >
                  {copiedUrl ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                </button>
              </dd>

              <dt className="text-slate-500">MIME type</dt>
              <dd className="font-mono text-[11px] text-slate-300">{task.mimeType}</dd>

              <dt className="text-slate-500">Range support</dt>
              <dd className="text-slate-300">
                {task.type === 'hls'
                  ? 'Segmented playlist (parallel resume supported)'
                  : task.acceptRanges
                    ? 'Yes (multi-thread pause & resume)'
                    : 'No (single sequential stream)'}
              </dd>

              <dt className="text-slate-500">ETag / Validator</dt>
              <dd className="truncate font-mono text-[11px] text-slate-400">
                {task.etag || task.lastModified || 'None provided'}
              </dd>

              {task.hlsMeta && (
                <>
                  <dt className="text-slate-500">Stream variant</dt>
                  <dd className="font-mono text-[11px] text-slate-300">
                    {[
                      task.hlsMeta.resolution,
                      task.hlsMeta.bandwidth ? formatBitrate(task.hlsMeta.bandwidth) : null,
                      `${task.hlsMeta.totalSegments} segments`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </dd>
                </>
              )}
            </dl>

            {/* SHA-256 Integrity Check */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-slate-200">SHA-256 Checksum Verification</span>
                {task.checksumStatus === 'match' && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Match verified
                  </span>
                )}
                {task.checksumStatus === 'mismatch' && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-400">
                    <ShieldX className="h-3.5 w-3.5" />
                    Hash mismatch
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={hashInput}
                  onChange={(e) => setHashInput(e.target.value)}
                  onBlur={handleHashBlur}
                  placeholder="Optional expected SHA-256 (64 hex chars)"
                  spellCheck={false}
                  className="flex-1 rounded-md border border-white/[0.08] bg-[#0B0E14] px-3 py-1.5 font-mono text-[11px] text-slate-200 placeholder:text-slate-600 focus:border-[#38BDF8]/50 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleVerify}
                  disabled={!task.hasCachedData || task.checksumStatus === 'verifying'}
                  className="flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-white/[0.04] px-3 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/[0.09] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  {task.checksumStatus === 'verifying' && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  {task.checksumStatus === 'verifying' ? 'Hashing...' : 'Verify'}
                </button>
              </div>

              {hashError && <p className="text-[11px] text-rose-400">{hashError}</p>}

              {task.actualSha256 && (
                <div className="flex items-center justify-between gap-2 rounded-md border border-white/[0.07] bg-[#0B0E14] px-3 py-2">
                  <span className="truncate font-mono text-[11px] text-slate-300" title={task.actualSha256}>
                    {task.actualSha256}
                  </span>
                  <button
                    type="button"
                    onClick={() => onCopyText('SHA-256', task.actualSha256 || '')}
                    aria-label="Copy computed SHA-256"
                    className="shrink-0 rounded p-1 text-slate-500 hover:bg-white/[0.06] hover:text-slate-200"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                </div>
              )}

              {!task.hasCachedData && (
                <p className="text-[11px] text-slate-500">
                  Checksum verification is available while downloaded chunks remain in browser storage.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
