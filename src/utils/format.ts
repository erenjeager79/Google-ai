export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const val = bytes / Math.pow(k, i);
  const precision = i === 0 ? 0 : val >= 100 ? 0 : val >= 10 ? 1 : decimals;
  return `${val.toFixed(precision)} ${units[i]}`;
}

export function formatSpeed(bps: number | null | undefined): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '0 B/s';
  return `${formatBytes(bps)}/s`;
}

export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  if (seconds < 1) return '<1s';
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function formatBitrate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return 'Unknown bitrate';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

export function formatByteOffset(byte: number): string {
  return formatBytes(byte, 2);
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeExpectedHash(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '');
  if (!cleaned) return null;
  if (/^[0-9a-f]{64}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export interface ParsedBatchLine {
  id: string;
  url: string;
  customFilename?: string;
  valid: boolean;
  reason?: string;
}

export function parseBatchInput(text: string): ParsedBatchLine[] {
  const lines = text.split(/\r?\n/);
  const seen = new Set<string>();
  const results: ParsedBatchLine[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;

    // Support optional "url | filename" syntax
    const pipeIdx = raw.indexOf('|');
    const urlPart = (pipeIdx >= 0 ? raw.slice(0, pipeIdx) : raw).trim();
    const customFilename = pipeIdx >= 0 ? raw.slice(pipeIdx + 1).trim() || undefined : undefined;

    if (!isValidHttpUrl(urlPart)) {
      results.push({
        id: `batch-${i}-${urlPart.slice(0, 12)}`,
        url: urlPart,
        customFilename,
        valid: false,
        reason: 'Must start with http:// or https://',
      });
      continue;
    }

    if (seen.has(urlPart)) {
      continue; // Deduplicate identical URLs silently
    }
    seen.add(urlPart);

    results.push({
      id: `batch-${i}-${urlPart.slice(0, 16)}`,
      url: urlPart,
      customFilename,
      valid: true,
    });
  }

  return results;
}

export function getHostLabel(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function ensureExtension(filename: string, ext: 'ts' | 'mp4'): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.m3u8') || lower.endsWith('.m3u')) {
    return filename.replace(/\.m3u8?$/i, `.${ext}`);
  }
  if (!lower.endsWith(`.${ext}`)) {
    return `${filename}.${ext}`;
  }
  return filename;
}
