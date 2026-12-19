import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Download,
  FileDown,
  Layers,
  ListPlus,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  ShieldX,
  Trash2,
} from 'lucide-react';
import type { DownloadTask, SegmentRecord } from '../types.ts';
import { formatBytes, formatEta, formatSpeed, getHostLabel } from '../utils/format.ts';

interface QueueTableProps {
  tasks: DownloadTask[];
  segmentsByTask: Record<string, SegmentRecord[]>;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onStart: (taskId: string) => void;
  onPause: (taskId: string) => void;
  onRetry: (taskId: string) => void;
  onRemove: (taskId: string) => void;
  onSaveAgain: (taskId: string) => void;
  onMovePriority: (taskId: string, dir: 'up' | 'down') => void;
  onOpenAdd: () => void;
  onOpenBatch: () => void;
  hasActiveFilter: boolean;
  onResetFilter: () => void;
}

function getTaskProgress(task: DownloadTask, segments: SegmentRecord[]): number | null {
  if (task.status === 'completed') return 100;
  if (task.type === 'hls' && task.hlsMeta && task.hlsMeta.totalSegments > 0) {
    const done = segments.filter((s) => s.status === 'completed').length;
    return Math.min(100, (done / task.hlsMeta.totalSegments) * 100);
  }
  if (task.totalBytes !== null && task.totalBytes > 0) {
    return Math.min(100, (task.downloadedBytes / task.totalBytes) * 100);
  }
  return null;
}

function StatusLabel({ task }: { task: DownloadTask }) {
  switch (task.status) {
    case 'downloading':
      return (
        <span className="inline-flex items-center gap-1 text-[#38BDF8]">
          <Download className="h-3 w-3 shrink-0" />
          <span>Downloading</span>
        </span>
      );
    case 'assembling':
      return (
        <span className="inline-flex items-center gap-1 text-[#7DD3FC]">
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
          <span>Assembling</span>
        </span>
      );
    case 'queued':
      return (
        <span className="inline-flex items-center gap-1 text-slate-400">
          <Clock className="h-3 w-3 shrink-0" />
          <span>Queued</span>
        </span>
      );
    case 'paused':
      return (
        <span className="inline-flex items-center gap-1 text-amber-400">
          <Pause className="h-3 w-3 shrink-0" />
          <span>Paused</span>
        </span>
      );
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1 text-emerald-400">
          <CheckCircle2 className="h-3 w-3 shrink-0" />
          <span>Completed</span>
        </span>
      );
    case 'error':
      return (
        <span className="inline-flex items-center gap-1 text-rose-400">
          <AlertCircle className="h-3 w-3 shrink-0" />
          <span>Failed</span>
        </span>
      );
    case 'probing':
      return (
        <span className="inline-flex items-center gap-1 text-slate-300">
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
          <span>Probing</span>
        </span>
      );
  }
}

export function QueueTable({
  tasks,
  segmentsByTask,
  selectedTaskId,
  onSelectTask,
  onStart,
  onPause,
  onRetry,
  onRemove,
  onSaveAgain,
  onMovePriority,
  onOpenAdd,
  onOpenBatch,
  hasActiveFilter,
  onResetFilter,
}: QueueTableProps) {
  if (tasks.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-white/[0.08] bg-[#11161F]">
          <Layers className="h-5 w-5 text-slate-400" />
        </div>
        <h2 className="font-display text-lg font-semibold tracking-tight text-slate-100">
          {hasActiveFilter ? 'No matching downloads' : 'Queue is empty'}
        </h2>
        <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-slate-400">
          {hasActiveFilter
            ? 'Adjust your search query or switch back to all downloads to inspect the queue.'
            : 'Paste any direct HTTP/HTTPS file link, HLS (.m3u8) playlist, or a batch URL list. Transfers split across parallel threads and persist locally for pause and resume.'}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          {hasActiveFilter ? (
            <button
              type="button"
              onClick={onResetFilter}
              className="rounded-md border border-white/[0.12] bg-white/[0.04] px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0"
            >
              Show all downloads
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onOpenAdd}
                className="flex items-center gap-1.5 rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#0B0E14] transition-colors hover:bg-[#7DD3FC] whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Download
              </button>
              <button
                type="button"
                onClick={onOpenBatch}
                className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/[0.03] px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-white/[0.18] hover:bg-white/[0.06] whitespace-nowrap shrink-0"
              >
                <ListPlus className="h-3.5 w-3.5" />
                Batch Import
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto">
      <table className="w-full min-w-[780px] border-collapse text-left">
        <thead className="sticky top-0 z-10 border-b border-white/[0.08] bg-[#0F141C] text-[11px] font-medium text-slate-400">
          <tr>
            <th className="py-2.5 pl-5 pr-3 font-medium">Transfer</th>
            <th className="w-[210px] px-3 py-2.5 font-medium">Progress</th>
            <th className="w-[120px] px-3 py-2.5 text-right font-medium">Size</th>
            <th className="w-[105px] px-3 py-2.5 text-right font-medium">Speed</th>
            <th className="w-[82px] px-3 py-2.5 text-right font-medium">ETA</th>
            <th className="w-[168px] py-2.5 pl-3 pr-5 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.06] text-[13px]">
          {tasks.map((task, idx) => {
            const segments = segmentsByTask[task.id] || [];
            const progress = getTaskProgress(task, segments);
            const selected = task.id === selectedTaskId;
            const completedSegs = segments.filter((s) => s.status === 'completed').length;
            const activeSegs = segments.filter((s) => s.status === 'active').length;

            const barColor =
              task.status === 'completed'
                ? 'bg-emerald-500'
                : task.status === 'error'
                  ? 'bg-rose-500'
                  : task.status === 'paused'
                    ? 'bg-amber-400/80'
                    : 'bg-[#38BDF8]';

            return (
              <tr
                key={task.id}
                onClick={() => onSelectTask(task.id)}
                className={`group cursor-pointer transition-colors ${
                  selected ? 'bg-[#38BDF8]/[0.07]' : 'hover:bg-[#161C27]'
                }`}
              >
                {/* Transfer name + unboxed metadata */}
                <td className="max-w-[360px] py-3 pl-5 pr-3">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-slate-100" title={task.filename}>
                      {task.filename}
                    </span>
                    {task.checksumStatus === 'match' && (
                      <ShieldCheck
                        className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                        aria-label="SHA-256 checksum verified"
                      />
                    )}
                    {task.checksumStatus === 'mismatch' && (
                      <ShieldX
                        className="h-3.5 w-3.5 shrink-0 text-rose-400"
                        aria-label="SHA-256 checksum mismatch"
                      />
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-slate-400">
                    <StatusLabel task={task} />
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className="font-mono text-slate-400">
                      {task.type === 'hls' ? 'HLS' : task.acceptRanges ? 'HTTP Range' : 'HTTP Stream'}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {task.type === 'hls'
                        ? `${completedSegs}/${task.hlsMeta?.totalSegments ?? segments.length} segs`
                        : `${activeSegs > 0 ? activeSegs : Math.min(task.threadCount, segments.length || 1)} ${
                            (segments.length || 1) === 1 ? 'thread' : 'threads'
                          }`}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className="truncate text-slate-500">{getHostLabel(task.finalUrl)}</span>
                  </div>
                </td>

                {/* Progress bar + percentage */}
                <td className="px-3 py-3">
                  <div className="flex items-center gap-2.5">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                      {progress !== null ? (
                        <div
                          className={`h-full transition-[width] duration-150 ${barColor}`}
                          style={{ width: `${progress}%` }}
                        />
                      ) : (
                        <div className="h-full w-1/3 animate-pulse bg-[#38BDF8]/60" />
                      )}
                    </div>
                    <span className="w-11 text-right font-mono text-[11px] tabular-nums text-slate-300">
                      {progress !== null ? `${progress.toFixed(progress >= 100 ? 0 : 1)}%` : '—'}
                    </span>
                  </div>
                </td>

                {/* Downloaded / Total bytes */}
                <td className="px-3 py-3 text-right font-mono text-[12px] tabular-nums text-slate-300 whitespace-nowrap">
                  {task.status === 'completed'
                    ? formatBytes(task.totalBytes ?? task.downloadedBytes)
                    : task.totalBytes !== null
                      ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`
                      : formatBytes(task.downloadedBytes)}
                </td>

                {/* Live Speed */}
                <td className="px-3 py-3 text-right font-mono text-[12px] tabular-nums whitespace-nowrap">
                  <span
                    className={
                      task.status === 'downloading' && task.speedBps > 0
                        ? 'text-[#7DD3FC]'
                        : 'text-slate-500'
                    }
                  >
                    {task.status === 'downloading' ? formatSpeed(task.speedBps) : '—'}
                  </span>
                </td>

                {/* ETA */}
                <td className="px-3 py-3 text-right font-mono text-[12px] tabular-nums text-slate-400 whitespace-nowrap">
                  {task.status === 'downloading' ? formatEta(task.etaSeconds) : '—'}
                </td>

                {/* Action buttons */}
                <td
                  className="py-3 pl-3 pr-5 text-right"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="inline-flex items-center justify-end gap-0.5">
                    {(task.status === 'downloading' || task.status === 'queued') && (
                      <button
                        type="button"
                        onClick={() => onPause(task.id)}
                        title="Pause"
                        aria-label={`Pause ${task.filename}`}
                        className="rounded p-1.5 text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-amber-300"
                      >
                        <Pause className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {task.status === 'paused' && (
                      <button
                        type="button"
                        onClick={() => onStart(task.id)}
                        title="Resume"
                        aria-label={`Resume ${task.filename}`}
                        className="rounded p-1.5 text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-[#38BDF8]"
                      >
                        <Play className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {task.status === 'error' && (
                      <button
                        type="button"
                        onClick={() => onRetry(task.id)}
                        title="Retry"
                        aria-label={`Retry ${task.filename}`}
                        className="rounded p-1.5 text-rose-400 transition-colors hover:bg-white/[0.08] hover:text-rose-300"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {task.status === 'completed' && task.hasCachedData && (
                      <button
                        type="button"
                        onClick={() => onSaveAgain(task.id)}
                        title="Save to device again"
                        aria-label={`Save ${task.filename} again`}
                        className="rounded p-1.5 text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-emerald-300"
                      >
                        <FileDown className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {(task.status === 'queued' || task.status === 'paused') && (
                      <>
                        <button
                          type="button"
                          onClick={() => onMovePriority(task.id, 'up')}
                          disabled={idx === 0}
                          title="Move up in queue"
                          aria-label={`Move ${task.filename} up`}
                          className="rounded p-1.5 text-slate-500 transition-colors hover:bg-white/[0.08] hover:text-slate-200 disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onMovePriority(task.id, 'down')}
                          disabled={idx === tasks.length - 1}
                          title="Move down in queue"
                          aria-label={`Move ${task.filename} down`}
                          className="rounded p-1.5 text-slate-500 transition-colors hover:bg-white/[0.08] hover:text-slate-200 disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => onRemove(task.id)}
                      title="Remove"
                      aria-label={`Remove ${task.filename}`}
                      className="rounded p-1.5 text-slate-500 transition-colors hover:bg-rose-500/[0.12] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
