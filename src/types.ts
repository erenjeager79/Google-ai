export type TransferType = 'http' | 'hls';

export type TaskStatus =
  | 'queued'
  | 'probing'
  | 'downloading'
  | 'paused'
  | 'assembling'
  | 'completed'
  | 'error';

export type SegmentStatus = 'pending' | 'active' | 'paused' | 'completed' | 'error';

export type ChecksumStatus = 'none' | 'verifying' | 'match' | 'mismatch' | 'error';

export type FilterView = 'all' | 'downloading' | 'queued' | 'paused' | 'completed' | 'error';

export interface HlsVariant {
  url: string;
  bandwidth: number;
  averageBandwidth?: number;
  resolution?: string;
  codecs?: string;
  frameRate?: number;
  name?: string;
}

export interface HlsByteRange {
  length: number;
  offset: number;
}

export interface HlsSegmentInfo {
  index: number;
  url: string;
  duration: number;
  byteRange?: HlsByteRange;
  title?: string;
}

export interface HlsMapInfo {
  url: string;
  byteRange?: HlsByteRange;
}

export interface HlsParsedManifest {
  isMaster: boolean;
  playlistUrl: string;
  variants: HlsVariant[];
  segments: HlsSegmentInfo[];
  initMap: HlsMapInfo | null;
  totalDuration: number;
  isLive: boolean;
  isEncrypted: boolean;
  encryptionMethod?: string;
  targetDuration?: number;
  containerExt: 'ts' | 'mp4';
}

export interface ProbeResult {
  url: string;
  finalUrl: string;
  filename: string;
  mimeType: string;
  totalBytes: number | null;
  acceptRanges: boolean;
  etag: string | null;
  lastModified: string | null;
  detectedType: TransferType;
  statusCode: number;
  redirectCount: number;
  hls?: HlsParsedManifest;
}

export interface TaskHlsMeta {
  variantLabel?: string;
  bandwidth?: number;
  resolution?: string;
  initMap?: HlsMapInfo | null;
  totalSegments: number;
  totalDuration: number;
  isLive: boolean;
  isEncrypted: boolean;
  encryptionMethod?: string;
  containerExt: 'ts' | 'mp4';
}

export interface DownloadTask {
  id: string;
  url: string;
  finalUrl: string;
  filename: string;
  mimeType: string;
  type: TransferType;
  totalBytes: number | null;
  downloadedBytes: number;
  status: TaskStatus;
  acceptRanges: boolean;
  etag: string | null;
  lastModified: string | null;
  threadCount: number;
  priority: number;
  errorMessage: string | null;
  warningMessage: string | null;
  speedBps: number;
  etaSeconds: number | null;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  expectedSha256: string | null;
  actualSha256: string | null;
  checksumStatus: ChecksumStatus;
  hasCachedData: boolean;
  hlsMeta?: TaskHlsMeta;
  /** Latest rolling aggregate bytes/sec points (up to 60s at 1s intervals) */
  speedHistory: number[];
}

export interface SegmentRecord {
  id: string; // `${taskId}:${index}`
  taskId: string;
  index: number;
  startByte: number;
  endByte: number | null; // inclusive byte index for HTTP range, null for single-stream or HLS
  downloadedBytes: number;
  totalBytes: number | null;
  status: SegmentStatus;
  speedBps: number;
  retries: number;
  url?: string; // used for HLS segments
  byteRange?: HlsByteRange;
  duration?: number;
  error: string | null;
  isInitMap?: boolean;
}

export interface ChunkSlice {
  id: string; // `${taskId}:${segmentIndex}:${seq}`
  taskId: string;
  segmentIndex: number;
  seq: number;
  byteOffset: number; // offset inside segment
  data: ArrayBuffer;
}

export interface EngineSettings {
  maxConcurrentDownloads: number; // 1–6
  defaultThreads: number; // 1–16
  speedLimitBps: number; // 0 = unlimited
  autoStartOnAdd: boolean;
  autoVerifyChecksum: boolean;
}

export interface ToastItem {
  id: string;
  title: string;
  detail?: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

export interface StorageStats {
  usageBytes: number;
  quotaBytes: number;
  available: boolean;
}
