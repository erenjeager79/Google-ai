import type { HlsByteRange, HlsMapInfo, HlsParsedManifest, HlsSegmentInfo, HlsVariant } from '../types.ts';

function resolveUrl(ref: string, base: string): string {
  try {
    return new URL(ref, base).toString();
  } catch {
    return ref;
  }
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const key = match[1];
    const value = match[3] !== undefined ? match[3] : match[2];
    attrs[key] = value.trim();
  }
  return attrs;
}

function parseByteRange(raw: string, previousEndOffset: number): HlsByteRange | undefined {
  const parts = raw.trim().split('@');
  const length = Number.parseInt(parts[0], 10);
  if (!Number.isFinite(length) || length <= 0) return undefined;
  const offset = parts.length > 1 ? Number.parseInt(parts[1], 10) : previousEndOffset;
  if (!Number.isFinite(offset) || offset < 0) return undefined;
  return { length, offset };
}

export function isM3u8Content(text: string): boolean {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  return trimmed.startsWith('#EXTM3U');
}

export function parseHlsManifest(text: string, playlistUrl: string): HlsParsedManifest {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));

  if (isMaster) {
    const variants: HlsVariant[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      // Find next non-comment line as the variant playlist URI
      let uriLine = '';
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j].startsWith('#')) {
          uriLine = lines[j];
          i = j;
          break;
        }
      }
      if (!uriLine) continue;
      const bandwidth = Number.parseInt(attrs.BANDWIDTH || '0', 10) || 0;
      const avgBandwidth = attrs['AVERAGE-BANDWIDTH']
        ? Number.parseInt(attrs['AVERAGE-BANDWIDTH'], 10)
        : undefined;
      const frameRate = attrs['FRAME-RATE'] ? Number.parseFloat(attrs['FRAME-RATE']) : undefined;

      variants.push({
        url: resolveUrl(uriLine, playlistUrl),
        bandwidth,
        averageBandwidth: Number.isFinite(avgBandwidth) ? avgBandwidth : undefined,
        resolution: attrs.RESOLUTION || undefined,
        codecs: attrs.CODECS || undefined,
        frameRate: Number.isFinite(frameRate) ? frameRate : undefined,
        name: attrs.NAME || undefined,
      });
    }

    variants.sort((a, b) => b.bandwidth - a.bandwidth);

    return {
      isMaster: true,
      playlistUrl,
      variants,
      segments: [],
      initMap: null,
      totalDuration: 0,
      isLive: false,
      isEncrypted: false,
      containerExt: 'ts',
    };
  }

  // Media playlist
  const segments: HlsSegmentInfo[] = [];
  let initMap: HlsMapInfo | null = null;
  let hasEndList = false;
  let targetDuration: number | undefined;
  let isEncrypted = false;
  let encryptionMethod: string | undefined;

  let pendingDuration = 0;
  let pendingTitle: string | undefined;
  let pendingByteRange: HlsByteRange | undefined;
  let lastEndOffset = 0;
  let mapEndOffset = 0;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const val = Number.parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(val)) targetDuration = val;
      continue;
    }

    if (line.startsWith('#EXT-X-ENDLIST')) {
      hasEndList = true;
      continue;
    }

    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      const method = (attrs.METHOD || '').toUpperCase();
      if (method && method !== 'NONE') {
        isEncrypted = true;
        encryptionMethod = method;
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI && !initMap) {
        const range = attrs.BYTERANGE ? parseByteRange(attrs.BYTERANGE, mapEndOffset) : undefined;
        if (range) mapEndOffset = range.offset + range.length;
        initMap = {
          url: resolveUrl(attrs.URI, playlistUrl),
          byteRange: range,
        };
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const rest = line.slice('#EXTINF:'.length);
      const commaIdx = rest.indexOf(',');
      const durStr = commaIdx >= 0 ? rest.slice(0, commaIdx) : rest;
      const parsed = Number.parseFloat(durStr);
      pendingDuration = Number.isFinite(parsed) ? parsed : 0;
      pendingTitle = commaIdx >= 0 ? rest.slice(commaIdx + 1).trim() || undefined : undefined;
      continue;
    }

    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const range = parseByteRange(line.slice('#EXT-X-BYTERANGE:'.length), lastEndOffset);
      if (range) {
        pendingByteRange = range;
        lastEndOffset = range.offset + range.length;
      }
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    const segmentUrl = resolveUrl(line, playlistUrl);
    segments.push({
      index: segments.length,
      url: segmentUrl,
      duration: pendingDuration,
      byteRange: pendingByteRange,
      title: pendingTitle,
    });
    pendingDuration = 0;
    pendingTitle = undefined;
    pendingByteRange = undefined;
  }

  const totalDuration = segments.reduce((sum, s) => sum + s.duration, 0);
  const firstUrl = segments[0]?.url.toLowerCase() || '';
  const isFmp4 =
    Boolean(initMap) ||
    firstUrl.includes('.m4s') ||
    firstUrl.includes('.mp4') ||
    firstUrl.includes('.cmfv');

  return {
    isMaster: false,
    playlistUrl,
    variants: [],
    segments,
    initMap,
    totalDuration,
    isLive: !hasEndList,
    isEncrypted,
    encryptionMethod,
    targetDuration,
    containerExt: isFmp4 ? 'mp4' : 'ts',
  };
}
