import type {
  DownloadTask,
  EngineSettings,
  HlsParsedManifest,
  HlsVariant,
  ProbeResult,
  SegmentRecord,
  StorageStats,
  ToastItem,
} from '../types.ts';
import {
  assembleTaskBlob,
  deleteChunksForTask,
  deleteSegmentsForTask,
  deleteTaskCompletely,
  getAllTasks,
  getNextChunkSeq,
  getSegmentsForTask,
  getStorageStats,
  iterateTaskChunks,
  saveChunkSlice,
  saveSegments,
  saveTask,
} from './storage.ts';
import { TokenBucketLimiter, sleepWithAbort } from './rateLimiter.ts';
import { IncrementalSha256 } from '../utils/sha256.ts';
import { ensureExtension } from '../utils/format.ts';

const SETTINGS_KEY = 'conduit-engine-settings-v1';
const FLUSH_THRESHOLD_BYTES = 256 * 1024; // 256 KB per IndexedDB slice
const MIN_SPLIT_SIZE_BYTES = 256 * 1024; // Don't split tiny files under 256 KB
const MAX_RETRIES = 4;

export const DEFAULT_SETTINGS: EngineSettings = {
  maxConcurrentDownloads: 3,
  defaultThreads: 4,
  speedLimitBps: 0,
  autoStartOnAdd: true,
  autoVerifyChecksum: true,
};

export interface EngineSnapshot {
  tasks: DownloadTask[];
  segmentsByTask: Record<string, SegmentRecord[]>;
  settings: EngineSettings;
  storage: StorageStats;
  aggregateSpeedBps: number;
  activeCount: number;
  initialized: boolean;
}

export interface EnqueueOptions {
  probe: ProbeResult;
  filename?: string;
  threadCount?: number;
  expectedSha256?: string | null;
  startImmediately?: boolean;
  selectedHlsVariant?: HlsVariant;
  hlsMediaManifest?: HlsParsedManifest;
}

type SnapshotListener = (snapshot: EngineSnapshot) => void;
type ToastListener = (toast: ToastItem) => void;

function loadSettings(): EngineSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<EngineSettings>;
    return {
      maxConcurrentDownloads: clamp(
        Number(parsed.maxConcurrentDownloads) || DEFAULT_SETTINGS.maxConcurrentDownloads,
        1,
        6
      ),
      defaultThreads: clamp(
        Number(parsed.defaultThreads) || DEFAULT_SETTINGS.defaultThreads,
        1,
        16
      ),
      speedLimitBps: Math.max(0, Number(parsed.speedLimitBps) || 0),
      autoStartOnAdd:
        typeof parsed.autoStartOnAdd === 'boolean'
          ? parsed.autoStartOnAdd
          : DEFAULT_SETTINGS.autoStartOnAdd,
      autoVerifyChecksum:
        typeof parsed.autoVerifyChecksum === 'boolean'
          ? parsed.autoVerifyChecksum
          : DEFAULT_SETTINGS.autoVerifyChecksum,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

function buildProxyUrl(url: string, range?: string, ifRange?: string): string {
  const params = new URLSearchParams({ url });
  if (range) params.set('range', range);
  if (ifRange) params.set('ifRange', ifRange);
  return `/api/proxy?${params.toString()}`;
}

function triggerBrowserSave(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 60_000);
}

function createHttpSegments(
  taskId: string,
  totalBytes: number | null,
  acceptRanges: boolean,
  threadCount: number
): SegmentRecord[] {
  if (!acceptRanges || totalBytes === null || totalBytes < MIN_SPLIT_SIZE_BYTES || threadCount <= 1) {
    return [
      {
        id: `${taskId}:0`,
        taskId,
        index: 0,
        startByte: 0,
        endByte: totalBytes !== null && totalBytes > 0 ? totalBytes - 1 : null,
        downloadedBytes: 0,
        totalBytes,
        status: 'pending',
        speedBps: 0,
        retries: 0,
        error: null,
      },
    ];
  }

  const effectiveThreads = clamp(threadCount, 1, 16);
  const baseSize = Math.floor(totalBytes / effectiveThreads);
  const segments: SegmentRecord[] = [];

  for (let i = 0; i < effectiveThreads; i++) {
    const startByte = i * baseSize;
    const endByte = i === effectiveThreads - 1 ? totalBytes - 1 : (i + 1) * baseSize - 1;
    segments.push({
      id: `${taskId}:${i}`,
      taskId,
      index: i,
      startByte,
      endByte,
      downloadedBytes: 0,
      totalBytes: endByte - startByte + 1,
      status: 'pending',
      speedBps: 0,
      retries: 0,
      error: null,
    });
  }
  return segments;
}

function createHlsSegments(taskId: string, manifest: HlsParsedManifest): SegmentRecord[] {
  const segments: SegmentRecord[] = [];
  let segIndex = 0;

  if (manifest.initMap) {
    segments.push({
      id: `${taskId}:${segIndex}`,
      taskId,
      index: segIndex,
      startByte: manifest.initMap.byteRange?.offset ?? 0,
      endByte: manifest.initMap.byteRange
        ? manifest.initMap.byteRange.offset + manifest.initMap.byteRange.length - 1
        : null,
      downloadedBytes: 0,
      totalBytes: manifest.initMap.byteRange?.length ?? null,
      status: 'pending',
      speedBps: 0,
      retries: 0,
      url: manifest.initMap.url,
      byteRange: manifest.initMap.byteRange,
      duration: 0,
      error: null,
      isInitMap: true,
    });
    segIndex++;
  }

  for (const s of manifest.segments) {
    segments.push({
      id: `${taskId}:${segIndex}`,
      taskId,
      index: segIndex,
      startByte: s.byteRange?.offset ?? 0,
      endByte: s.byteRange ? s.byteRange.offset + s.byteRange.length - 1 : null,
      downloadedBytes: 0,
      totalBytes: s.byteRange?.length ?? null,
      status: 'pending',
      speedBps: 0,
      retries: 0,
      url: s.url,
      byteRange: s.byteRange,
      duration: s.duration,
      error: null,
    });
    segIndex++;
  }

  return segments;
}

class DownloadEngine {
  private tasks = new Map<string, DownloadTask>();
  private segments = new Map<string, SegmentRecord[]>();
  private controllers = new Map<string, AbortController>();
  private speedSamples = new Map<string, number>(); // bytes received since last 1s tick
  private segmentBytesDelta = new Map<string, number>(); // key `${taskId}:${segIdx}`
  private limiter = new TokenBucketLimiter();
  private settings: EngineSettings = loadSettings();
  private storage: StorageStats = { usageBytes: 0, quotaBytes: 0, available: false };
  private initialized = false;
  private listeners = new Set<SnapshotListener>();
  private toastListeners = new Set<ToastListener>();
  private uiTimer: number | null = null;
  private speedTimer: number | null = null;
  private persistDirtyTasks = new Set<string>();
  private persistTimer: number | null = null;

  constructor() {
    this.limiter.setLimitBps(this.settings.speedLimitBps);
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  subscribeToasts(listener: ToastListener): () => void {
    this.toastListeners.add(listener);
    return () => this.toastListeners.delete(listener);
  }

  private emitToast(title: string, tone: ToastItem['tone'], detail?: string): void {
    const item: ToastItem = {
      id: crypto.randomUUID(),
      title,
      detail,
      tone,
    };
    this.toastListeners.forEach((fn) => fn(item));
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  getSnapshot(): EngineSnapshot {
    const sorted = Array.from(this.tasks.values()).sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.createdAt - a.createdAt;
    });
    const segmentsByTask: Record<string, SegmentRecord[]> = {};
    for (const [taskId, segs] of this.segments.entries()) {
      segmentsByTask[taskId] = segs.map((s) => ({ ...s }));
    }

    let aggregateSpeedBps = 0;
    let activeCount = 0;
    for (const t of sorted) {
      if (t.status === 'downloading') {
        activeCount++;
        aggregateSpeedBps += t.speedBps;
      }
    }

    return {
      tasks: sorted.map((t) => ({ ...t, speedHistory: [...t.speedHistory] })),
      segmentsByTask,
      settings: { ...this.settings },
      storage: { ...this.storage },
      aggregateSpeedBps,
      activeCount,
      initialized: this.initialized,
    };
  }

  async init(): Promise<void> {
    if (this.initialized) return;

    try {
      const savedTasks = await getAllTasks();
      for (const t of savedTasks) {
        // Recover interrupted transfers safely to paused state
        if (t.status === 'downloading' || t.status === 'probing' || t.status === 'assembling') {
          t.status = 'paused';
          t.speedBps = 0;
          t.etaSeconds = null;
          await saveTask(t);
        }
        if (!Array.isArray(t.speedHistory)) {
          t.speedHistory = [];
        }
        this.tasks.set(t.id, t);
        const segs = await getSegmentsForTask(t.id);
        for (const s of segs) {
          if (s.status === 'active') {
            s.status = 'paused';
            s.speedBps = 0;
          }
        }
        this.segments.set(t.id, segs);
      }
    } catch (err) {
      console.error('Failed to hydrate download queue:', err);
    }

    await this.refreshStorage();
    this.initialized = true;
    this.startTimers();
    this.emit();
  }

  private startTimers(): void {
    if (this.uiTimer === null) {
      this.uiTimer = window.setInterval(() => {
        if (this.controllers.size > 0) {
          this.emit();
        }
      }, 250);
    }

    if (this.speedTimer === null) {
      this.speedTimer = window.setInterval(() => {
        let changed = false;
        for (const task of this.tasks.values()) {
          if (task.status === 'downloading') {
            const bytes = this.speedSamples.get(task.id) || 0;
            this.speedSamples.set(task.id, 0);
            // Smooth exponential moving average so UI speed stays readable
            task.speedBps = task.speedBps > 0 ? Math.round(task.speedBps * 0.4 + bytes * 0.6) : bytes;
            if (task.totalBytes !== null && task.speedBps > 0) {
              const remaining = Math.max(0, task.totalBytes - task.downloadedBytes);
              task.etaSeconds = remaining / task.speedBps;
            } else {
              task.etaSeconds = null;
            }
            task.speedHistory.push(bytes);
            if (task.speedHistory.length > 60) {
              task.speedHistory.shift();
            }

            const segs = this.segments.get(task.id) || [];
            for (const s of segs) {
              const key = `${task.id}:${s.index}`;
              const sb = this.segmentBytesDelta.get(key) || 0;
              this.segmentBytesDelta.set(key, 0);
              s.speedBps = s.status === 'active' ? Math.round(s.speedBps * 0.35 + sb * 0.65) : 0;
            }
            changed = true;
          } else if (task.speedBps !== 0) {
            task.speedBps = 0;
            task.etaSeconds = null;
            changed = true;
          }
        }
        if (changed) {
          this.emit();
        }
      }, 1000);
    }

    if (this.persistTimer === null) {
      this.persistTimer = window.setInterval(() => {
        if (this.persistDirtyTasks.size === 0) return;
        const ids = Array.from(this.persistDirtyTasks);
        this.persistDirtyTasks.clear();
        for (const id of ids) {
          const t = this.tasks.get(id);
          const s = this.segments.get(id);
          if (t) void saveTask(t);
          if (s) void saveSegments(s);
        }
      }, 1500);
    }
  }

  async refreshStorage(): Promise<void> {
    this.storage = await getStorageStats();
    this.emit();
  }

  updateSettings(patch: Partial<EngineSettings>): void {
    const next: EngineSettings = {
      maxConcurrentDownloads:
        patch.maxConcurrentDownloads !== undefined
          ? clamp(patch.maxConcurrentDownloads, 1, 6)
          : this.settings.maxConcurrentDownloads,
      defaultThreads:
        patch.defaultThreads !== undefined
          ? clamp(patch.defaultThreads, 1, 16)
          : this.settings.defaultThreads,
      speedLimitBps:
        patch.speedLimitBps !== undefined
          ? Math.max(0, patch.speedLimitBps)
          : this.settings.speedLimitBps,
      autoStartOnAdd:
        patch.autoStartOnAdd !== undefined ? patch.autoStartOnAdd : this.settings.autoStartOnAdd,
      autoVerifyChecksum:
        patch.autoVerifyChecksum !== undefined
          ? patch.autoVerifyChecksum
          : this.settings.autoVerifyChecksum,
    };

    this.settings = next;
    this.limiter.setLimitBps(next.speedLimitBps);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors on preferences
    }
    this.emit();
    this.schedule();
  }

  async enqueue(options: EnqueueOptions): Promise<DownloadTask> {
    const {
      probe,
      expectedSha256 = null,
      startImmediately = this.settings.autoStartOnAdd,
      selectedHlsVariant,
      hlsMediaManifest,
    } = options;

    const id = crypto.randomUUID();
    const isHls = probe.detectedType === 'hls' && Boolean(hlsMediaManifest || probe.hls);
    const threadCount = clamp(options.threadCount ?? this.settings.defaultThreads, 1, 16);

    let finalManifest = hlsMediaManifest || (probe.hls && !probe.hls.isMaster ? probe.hls : undefined);
    let filename = (options.filename || probe.filename || 'download').trim();

    if (isHls && finalManifest) {
      filename = ensureExtension(filename, finalManifest.containerExt);
    }

    const maxPriority = Array.from(this.tasks.values()).reduce(
      (max, t) => Math.max(max, t.priority),
      0
    );

    let warningMessage: string | null = null;
    if (isHls && finalManifest?.isEncrypted) {
      warningMessage = `Stream reports ${finalManifest.encryptionMethod || 'encryption'}. Encrypted segments may not play back after assembly.`;
    } else if (isHls && finalManifest?.isLive) {
      warningMessage = 'Live HLS playlist detected — only currently listed segments will be downloaded.';
    } else if (!isHls && !probe.acceptRanges) {
      warningMessage = 'Server does not advertise byte-range support. Using a single stream (resume restarts from 0).';
    } else if (!isHls && probe.totalBytes === null) {
      warningMessage = 'Remote host did not report total file size. Downloading as a single stream.';
    }

    const task: DownloadTask = {
      id,
      url: probe.url,
      finalUrl: probe.finalUrl,
      filename,
      mimeType: isHls
        ? finalManifest?.containerExt === 'mp4'
          ? 'video/mp4'
          : 'video/mp2t'
        : probe.mimeType,
      type: isHls ? 'hls' : 'http',
      totalBytes: isHls ? null : probe.totalBytes,
      downloadedBytes: 0,
      status: 'queued',
      acceptRanges: isHls ? true : probe.acceptRanges,
      etag: probe.etag,
      lastModified: probe.lastModified,
      threadCount,
      priority: maxPriority + 1,
      errorMessage: null,
      warningMessage,
      speedBps: 0,
      etaSeconds: null,
      createdAt: Date.now(),
      startedAt: null,
      completedAt: null,
      expectedSha256: expectedSha256 || null,
      actualSha256: null,
      checksumStatus: 'none',
      hasCachedData: false,
      speedHistory: [],
      hlsMeta:
        isHls && finalManifest
          ? {
              variantLabel: selectedHlsVariant?.resolution || selectedHlsVariant?.name,
              bandwidth: selectedHlsVariant?.bandwidth,
              resolution: selectedHlsVariant?.resolution,
              initMap: finalManifest.initMap,
              totalSegments: finalManifest.segments.length + (finalManifest.initMap ? 1 : 0),
              totalDuration: finalManifest.totalDuration,
              isLive: finalManifest.isLive,
              isEncrypted: finalManifest.isEncrypted,
              encryptionMethod: finalManifest.encryptionMethod,
              containerExt: finalManifest.containerExt,
            }
          : undefined,
    };

    const segments =
      isHls && finalManifest
        ? createHlsSegments(id, finalManifest)
        : createHttpSegments(id, probe.totalBytes, probe.acceptRanges, threadCount);

    this.tasks.set(id, task);
    this.segments.set(id, segments);

    await saveTask(task);
    await saveSegments(segments);

    this.emit();

    if (startImmediately) {
      // If active slots are available, scheduler starts it immediately
      this.schedule();
    }

    return task;
  }

  private schedule(): void {
    const active = Array.from(this.tasks.values()).filter((t) => t.status === 'downloading').length;
    const availableSlots = this.settings.maxConcurrentDownloads - active;
    if (availableSlots <= 0) return;

    const queued = Array.from(this.tasks.values())
      .filter((t) => t.status === 'queued')
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return a.createdAt - b.createdAt;
      });

    for (let i = 0; i < Math.min(availableSlots, queued.length); i++) {
      this.launchTask(queued[i].id);
    }
  }

  startTask(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    if (task.status === 'downloading' || task.status === 'completed' || task.status === 'assembling') {
      return;
    }
    task.errorMessage = null;
    if (task.status === 'error' && !task.acceptRanges && task.type === 'http') {
      // Non-range HTTP failures reset cleanly
      void this.restartTask(taskId);
      return;
    }
    task.status = 'queued';
    void saveTask(task);
    this.emit();
    this.schedule();
  }

  forceStartNow(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || task.status === 'downloading' || task.status === 'completed') return;
    const maxPrio = Array.from(this.tasks.values()).reduce((m, t) => Math.max(m, t.priority), 0);
    task.priority = maxPrio + 1;
    task.errorMessage = null;
    void saveTask(task);
    this.launchTask(taskId);
  }

  pauseTask(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const controller = this.controllers.get(taskId);
    if (controller) {
      controller.abort();
      this.controllers.delete(taskId);
    }
    if (task.status === 'downloading' || task.status === 'queued' || task.status === 'probing') {
      task.status = 'paused';
      task.speedBps = 0;
      task.etaSeconds = null;
      const segs = this.segments.get(taskId) || [];
      for (const s of segs) {
        if (s.status === 'active') {
          s.status = 'paused';
          s.speedBps = 0;
        }
      }
      void saveTask(task);
      void saveSegments(segs);
      this.emit();
      this.schedule();
    }
  }

  pauseAll(): void {
    for (const t of this.tasks.values()) {
      if (t.status === 'downloading' || t.status === 'queued') {
        this.pauseTask(t.id);
      }
    }
  }

  resumeAll(): void {
    for (const t of this.tasks.values()) {
      if (t.status === 'paused' || t.status === 'error') {
        t.status = 'queued';
        t.errorMessage = null;
        void saveTask(t);
      }
    }
    this.emit();
    this.schedule();
  }

  async restartTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    this.pauseTask(taskId);

    await deleteChunksForTask(taskId);
    await deleteSegmentsForTask(taskId);

    task.downloadedBytes = 0;
    task.speedBps = 0;
    task.etaSeconds = null;
    task.errorMessage = null;
    task.completedAt = null;
    task.actualSha256 = null;
    task.checksumStatus = 'none';
    task.hasCachedData = false;
    task.speedHistory = [];
    task.status = 'queued';

    if (task.type === 'http') {
      const segs = createHttpSegments(taskId, task.totalBytes, task.acceptRanges, task.threadCount);
      this.segments.set(taskId, segs);
      await saveSegments(segs);
    } else {
      const oldSegs = this.segments.get(taskId) || [];
      const resetSegs = oldSegs.map((s) => ({
        ...s,
        downloadedBytes: 0,
        status: 'pending' as const,
        speedBps: 0,
        retries: 0,
        error: null,
      }));
      this.segments.set(taskId, resetSegs);
      await saveSegments(resetSegs);
    }

    await saveTask(task);
    this.emit();
    this.schedule();
  }

  async updateTaskThreads(taskId: string, threads: number): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const clamped = clamp(threads, 1, 16);
    if (task.threadCount === clamped) return;

    task.threadCount = clamped;

    // For untouched HTTP range tasks, safely re-partition segments
    if (
      task.type === 'http' &&
      task.acceptRanges &&
      task.totalBytes !== null &&
      task.downloadedBytes === 0 &&
      (task.status === 'queued' || task.status === 'paused')
    ) {
      await deleteSegmentsForTask(taskId);
      const segs = createHttpSegments(taskId, task.totalBytes, task.acceptRanges, clamped);
      this.segments.set(taskId, segs);
      await saveSegments(segs);
    }

    await saveTask(task);
    this.emit();
  }

  movePriority(taskId: string, direction: 'up' | 'down'): void {
    const ordered = Array.from(this.tasks.values()).sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.createdAt - a.createdAt;
    });
    const idx = ordered.findIndex((t) => t.id === taskId);
    if (idx < 0) return;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= ordered.length) return;

    const current = ordered[idx];
    const target = ordered[swapIdx];
    const temp = current.priority;
    current.priority = target.priority === temp ? (direction === 'up' ? temp + 1 : temp - 1) : target.priority;
    target.priority = temp;

    void saveTask(current);
    void saveTask(target);
    this.emit();
  }

  async removeTask(taskId: string, deleteData = true): Promise<void> {
    const controller = this.controllers.get(taskId);
    if (controller) {
      controller.abort();
      this.controllers.delete(taskId);
    }
    this.tasks.delete(taskId);
    this.segments.delete(taskId);
    if (deleteData) {
      await deleteTaskCompletely(taskId);
    }
    await this.refreshStorage();
    this.emit();
    this.schedule();
  }

  async clearCompletedCache(): Promise<number> {
    let cleared = 0;
    for (const task of this.tasks.values()) {
      if (task.status === 'completed' && task.hasCachedData) {
        await deleteChunksForTask(task.id);
        task.hasCachedData = false;
        await saveTask(task);
        cleared++;
      }
    }
    await this.refreshStorage();
    if (cleared > 0) {
      this.emitToast(
        `Cleared cached data for ${cleared} completed ${cleared === 1 ? 'download' : 'downloads'}.`,
        'success'
      );
    }
    return cleared;
  }

  async saveCompletedAgain(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || !task.hasCachedData) {
      this.emitToast('Cached chunks are no longer available in browser storage.', 'warning');
      return;
    }
    const segs = this.segments.get(taskId) || [];
    const indexes = segs.map((s) => s.index).sort((a, b) => a - b);
    try {
      const blob = await assembleTaskBlob(taskId, indexes, task.mimeType);
      triggerBrowserSave(blob, task.filename);
      this.emitToast(`Saving ${task.filename}`, 'success');
    } catch (err) {
      this.emitToast('Failed to re-save file', 'error', (err as Error).message);
    }
  }

  async setExpectedHash(taskId: string, expected: string | null): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    task.expectedSha256 = expected;
    if (task.actualSha256) {
      task.checksumStatus = expected
        ? task.actualSha256 === expected
          ? 'match'
          : 'mismatch'
        : 'none';
    }
    await saveTask(task);
    this.emit();
  }

  async computeChecksum(taskId: string, overrideExpected?: string | null): Promise<string | null> {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    if (!task.hasCachedData) {
      this.emitToast('Cannot verify checksum because cached chunks were cleared.', 'warning');
      return null;
    }

    if (overrideExpected !== undefined) {
      task.expectedSha256 = overrideExpected;
    }

    task.checksumStatus = 'verifying';
    await saveTask(task);
    this.emit();

    try {
      const segs = this.segments.get(taskId) || [];
      const hasher = new IncrementalSha256();
      await iterateTaskChunks(taskId, segs.length, (slice) => {
        hasher.update(new Uint8Array(slice.data));
      });
      const digest = hasher.digestHex();
      task.actualSha256 = digest;
      if (task.expectedSha256) {
        task.checksumStatus = digest === task.expectedSha256 ? 'match' : 'mismatch';
        this.emitToast(
          task.checksumStatus === 'match' ? 'SHA-256 verified' : 'SHA-256 mismatch',
          task.checksumStatus === 'match' ? 'success' : 'error',
          task.filename
        );
      } else {
        task.checksumStatus = 'none';
      }
      await saveTask(task);
      this.emit();
      return digest;
    } catch (err) {
      task.checksumStatus = 'error';
      await saveTask(task);
      this.emit();
      this.emitToast('Checksum verification failed', 'error', (err as Error).message);
      return null;
    }
  }

  private launchTask(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task || this.controllers.has(taskId)) return;

    const controller = new AbortController();
    this.controllers.set(taskId, controller);

    task.status = 'downloading';
    task.errorMessage = null;
    task.startedAt = task.startedAt ?? Date.now();
    this.speedSamples.set(taskId, 0);
    void saveTask(task);
    this.emit();

    const runner =
      task.type === 'hls'
        ? this.runHlsTask(task, controller.signal)
        : this.runHttpTask(task, controller.signal);

    runner
      .then(async () => {
        if (controller.signal.aborted) return;
        this.controllers.delete(taskId);
        await this.finalizeTask(task);
        this.schedule();
      })
      .catch(async (err) => {
        this.controllers.delete(taskId);
        if (isAbortError(err) || controller.signal.aborted) {
          return;
        }
        task.status = 'error';
        task.speedBps = 0;
        task.etaSeconds = null;
        task.errorMessage = (err as Error)?.message || 'Download failed.';
        await saveTask(task);
        const segs = this.segments.get(taskId) || [];
        await saveSegments(segs);
        this.emitToast('Download failed', 'error', `${task.filename}: ${task.errorMessage}`);
        this.emit();
        this.schedule();
      });
  }

  private async runHttpTask(task: DownloadTask, signal: AbortSignal): Promise<void> {
    const segs = this.segments.get(task.id) || [];
    const incomplete = segs.filter((s) => s.status !== 'completed');

    if (incomplete.length === 0) return;

    await Promise.all(
      incomplete.map((seg) => this.downloadHttpSegmentWithRetry(task, seg, signal))
    );
  }

  private async downloadHttpSegmentWithRetry(
    task: DownloadTask,
    seg: SegmentRecord,
    signal: AbortSignal
  ): Promise<void> {
    let attempt = 0;
    while (true) {
      if (signal.aborted) {
        seg.status = 'paused';
        seg.speedBps = 0;
        return;
      }

      try {
        await this.downloadHttpSegment(task, seg, signal);
        return;
      } catch (err) {
        if (isAbortError(err) || signal.aborted) {
          seg.status = 'paused';
          seg.speedBps = 0;
          return;
        }
        attempt++;
        seg.retries = attempt;
        seg.error = (err as Error)?.message || 'Segment transfer error';
        this.persistDirtyTasks.add(task.id);

        if (attempt > MAX_RETRIES) {
          seg.status = 'error';
          seg.speedBps = 0;
          throw err;
        }

        seg.status = 'pending';
        seg.speedBps = 0;
        const backoffMs = Math.min(10000, 1000 * Math.pow(2, attempt - 1));
        await sleepWithAbort(backoffMs, signal);
      }
    }
  }

  private async downloadHttpSegment(
    task: DownloadTask,
    seg: SegmentRecord,
    signal: AbortSignal
  ): Promise<void> {
    seg.status = 'active';
    seg.error = null;
    this.persistDirtyTasks.add(task.id);

    const isRanged = task.acceptRanges && seg.endByte !== null;
    let resumeStart = seg.startByte + seg.downloadedBytes;

    // Already finished
    if (isRanged && seg.endByte !== null && resumeStart > seg.endByte) {
      seg.status = 'completed';
      seg.speedBps = 0;
      return;
    }

    const rangeHeader = isRanged ? `bytes=${resumeStart}-${seg.endByte}` : undefined;
    const ifRange =
      isRanged && seg.downloadedBytes > 0 ? task.etag || task.lastModified || undefined : undefined;

    const proxyUrl = buildProxyUrl(task.finalUrl, rangeHeader, ifRange);
    const headers: Record<string, string> = {};
    if (rangeHeader) headers.Range = rangeHeader;
    if (ifRange) headers['If-Range'] = ifRange;

    const response = await fetch(proxyUrl, { headers, signal });

    if (response.status === 416) {
      // Remote file likely changed or segment already past EOF
      throw new Error('Remote server rejected byte range (HTTP 416). Try restarting this download.');
    }

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: string };
        if (body.error) detail = body.error;
      } catch {
        // Ignore JSON parse error
      }
      throw new Error(detail);
    }

    // Detect if server ignored Range on a resumed segment (returned 200 instead of 206)
    if (isRanged && response.status === 200 && seg.downloadedBytes > 0) {
      task.warningMessage = 'Remote file changed or Range was ignored; restarting transfer cleanly.';
      if (seg.index === 0 && (this.segments.get(task.id)?.length || 1) === 1) {
        await deleteChunksForTask(task.id);
        seg.downloadedBytes = 0;
        task.downloadedBytes = 0;
        resumeStart = 0;
      } else {
        throw new Error('Remote file changed since pausing. Please restart this download.');
      }
    }

    // If single-stream and response reports content-length, capture it
    if (!isRanged && task.totalBytes === null) {
      const cl = response.headers.get('content-length');
      if (cl) {
        const parsed = Number.parseInt(cl, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          task.totalBytes = parsed;
          seg.totalBytes = parsed;
          seg.endByte = parsed - 1;
        }
      }
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Streaming response is not available in this browser.');
    }

    let seq = await getNextChunkSeq(task.id, seg.index);
    let pendingBuffers: Uint8Array[] = [];
    let pendingSize = 0;
    let sliceStartOffset = seg.downloadedBytes;

    const flushPending = async () => {
      if (pendingSize === 0) return;
      const merged = new Uint8Array(pendingSize);
      let cursor = 0;
      for (const b of pendingBuffers) {
        merged.set(b, cursor);
        cursor += b.byteLength;
      }
      await saveChunkSlice({
        id: `${task.id}:${seg.index}:${seq}`,
        taskId: task.id,
        segmentIndex: seg.index,
        seq,
        byteOffset: sliceStartOffset,
        data: merged.buffer,
      });
      seq++;
      sliceStartOffset += pendingSize;
      pendingBuffers = [];
      pendingSize = 0;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        await this.limiter.consume(value.byteLength, signal);

        pendingBuffers.push(value);
        pendingSize += value.byteLength;

        seg.downloadedBytes += value.byteLength;
        task.downloadedBytes += value.byteLength;

        this.speedSamples.set(task.id, (this.speedSamples.get(task.id) || 0) + value.byteLength);
        const segKey = `${task.id}:${seg.index}`;
        this.segmentBytesDelta.set(segKey, (this.segmentBytesDelta.get(segKey) || 0) + value.byteLength);

        if (pendingSize >= FLUSH_THRESHOLD_BYTES) {
          await flushPending();
          this.persistDirtyTasks.add(task.id);
        }
      }

      await flushPending();
      seg.status = 'completed';
      seg.speedBps = 0;
      await saveSegments([seg]);
      await saveTask(task);
    } catch (err) {
      if (isAbortError(err) || signal.aborted) {
        seg.status = 'paused';
        seg.speedBps = 0;
      }
      // Persist whatever was buffered before abort/error so pause keeps every byte
      try {
        await flushPending();
        await saveSegments([seg]);
        await saveTask(task);
      } catch {
        // Ignore persistence error during abort
      }
      try {
        await reader.cancel();
      } catch {
        // Already cancelled
      }
      throw err;
    }
  }

  private async runHlsTask(task: DownloadTask, signal: AbortSignal): Promise<void> {
    const segs = this.segments.get(task.id) || [];
    const initSeg = segs.find((s) => s.isInitMap && s.status !== 'completed');

    // Download fMP4 init segment first if needed
    if (initSeg) {
      await this.downloadHlsSegmentWithRetry(task, initSeg, signal);
    }

    const pendingQueue = segs.filter((s) => !s.isInitMap && s.status !== 'completed');
    if (pendingQueue.length === 0) return;

    const workerCount = Math.min(clamp(task.threadCount, 1, 16), pendingQueue.length);
    let cursor = 0;

    const runWorker = async () => {
      while (true) {
        if (signal.aborted) return;
        const nextIdx = cursor++;
        if (nextIdx >= pendingQueue.length) return;
        const seg = pendingQueue[nextIdx];
        await this.downloadHlsSegmentWithRetry(task, seg, signal);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  }

  private async downloadHlsSegmentWithRetry(
    task: DownloadTask,
    seg: SegmentRecord,
    signal: AbortSignal
  ): Promise<void> {
    let attempt = 0;
    while (true) {
      if (signal.aborted) {
        seg.status = 'paused';
        seg.speedBps = 0;
        return;
      }
      try {
        await this.downloadHlsSegment(task, seg, signal);
        return;
      } catch (err) {
        if (isAbortError(err) || signal.aborted) {
          seg.status = 'paused';
          seg.speedBps = 0;
          return;
        }
        attempt++;
        seg.retries = attempt;
        seg.error = (err as Error)?.message || 'Segment failed';
        this.persistDirtyTasks.add(task.id);
        if (attempt > MAX_RETRIES) {
          seg.status = 'error';
          seg.speedBps = 0;
          throw err;
        }
        seg.status = 'pending';
        await sleepWithAbort(Math.min(8000, 800 * Math.pow(2, attempt - 1)), signal);
      }
    }
  }

  private async downloadHlsSegment(
    task: DownloadTask,
    seg: SegmentRecord,
    signal: AbortSignal
  ): Promise<void> {
    if (!seg.url) throw new Error('Missing HLS segment URL.');
    seg.status = 'active';
    seg.error = null;
    this.persistDirtyTasks.add(task.id);

    const rangeHeader = seg.byteRange
      ? `bytes=${seg.byteRange.offset}-${seg.byteRange.offset + seg.byteRange.length - 1}`
      : undefined;

    const proxyUrl = buildProxyUrl(seg.url, rangeHeader);
    const response = await fetch(proxyUrl, {
      headers: rangeHeader ? { Range: rangeHeader } : undefined,
      signal,
    });

    if (!response.ok) {
      throw new Error(`Segment ${seg.index + 1} failed with HTTP ${response.status}`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      const buf = await response.arrayBuffer();
      await this.limiter.consume(buf.byteLength, signal);
      await saveChunkSlice({
        id: `${task.id}:${seg.index}:0`,
        taskId: task.id,
        segmentIndex: seg.index,
        seq: 0,
        byteOffset: 0,
        data: buf,
      });
      seg.downloadedBytes = buf.byteLength;
      seg.totalBytes = buf.byteLength;
      task.downloadedBytes += buf.byteLength;
      this.speedSamples.set(task.id, (this.speedSamples.get(task.id) || 0) + buf.byteLength);
      seg.status = 'completed';
      seg.speedBps = 0;
      await saveSegments([seg]);
      return;
    }

    const parts: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        await this.limiter.consume(value.byteLength, signal);
        parts.push(value);
        total += value.byteLength;
        seg.downloadedBytes = total;
        task.downloadedBytes += value.byteLength;
        this.speedSamples.set(task.id, (this.speedSamples.get(task.id) || 0) + value.byteLength);
        const segKey = `${task.id}:${seg.index}`;
        this.segmentBytesDelta.set(segKey, (this.segmentBytesDelta.get(segKey) || 0) + value.byteLength);
      }

      const merged = new Uint8Array(total);
      let cursor = 0;
      for (const p of parts) {
        merged.set(p, cursor);
        cursor += p.byteLength;
      }

      await saveChunkSlice({
        id: `${task.id}:${seg.index}:0`,
        taskId: task.id,
        segmentIndex: seg.index,
        seq: 0,
        byteOffset: 0,
        data: merged.buffer,
      });

      seg.totalBytes = total;
      seg.status = 'completed';
      seg.speedBps = 0;
      await saveSegments([seg]);
      this.persistDirtyTasks.add(task.id);
    } catch (err) {
      // Roll back partial HLS segment byte count so retry stays accurate
      task.downloadedBytes = Math.max(0, task.downloadedBytes - total);
      seg.downloadedBytes = 0;
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private async finalizeTask(task: DownloadTask): Promise<void> {
    const segs = this.segments.get(task.id) || [];
    const hasIncomplete = segs.some((s) => s.status !== 'completed');
    if (hasIncomplete) return;

    task.status = 'assembling';
    task.speedBps = 0;
    task.etaSeconds = 0;
    task.hasCachedData = true;
    if (task.totalBytes === null) {
      task.totalBytes = task.downloadedBytes;
    }
    await saveTask(task);
    this.emit();

    const orderedIndexes = segs.map((s) => s.index).sort((a, b) => a - b);
    const blob = await assembleTaskBlob(task.id, orderedIndexes, task.mimeType);
    task.totalBytes = blob.size;
    task.downloadedBytes = blob.size;

    if (this.settings.autoVerifyChecksum && task.expectedSha256) {
      await this.computeChecksum(task.id, task.expectedSha256);
    }

    task.status = 'completed';
    task.completedAt = Date.now();
    await saveTask(task);
    await this.refreshStorage();

    triggerBrowserSave(blob, task.filename);
    this.emitToast('Download complete', 'success', task.filename);
    this.emit();
  }
}

export const downloadEngine = new DownloadEngine();
