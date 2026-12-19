import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

export class UnsafeUrlError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'UnsafeUrlError';
    this.statusCode = statusCode;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inCidr4(ipInt: number, base: string, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

export function isBlockedIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase();
  if (ip.includes('%')) {
    ip = ip.split('%')[0];
  }

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice('::ffff:'.length);
    if (net.isIPv4(rest)) {
      ip = rest;
    } else if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(rest)) {
      const [hi, lo] = rest.split(':').map((h) => Number.parseInt(h, 16));
      ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    } else {
      return true;
    }
  }

  const version = net.isIP(ip);
  if (version === 4) {
    const n = ipv4ToInt(ip);
    const blockedCidrs: Array<[string, number]> = [
      ['0.0.0.0', 8],
      ['10.0.0.0', 8],
      ['100.64.0.0', 10],
      ['127.0.0.0', 8],
      ['169.254.0.0', 16],
      ['172.16.0.0', 12],
      ['192.0.0.0', 24],
      ['192.0.2.0', 24],
      ['192.168.0.0', 16],
      ['198.18.0.0', 15],
      ['198.51.100.0', 24],
      ['203.0.113.0', 24],
      ['224.0.0.0', 4],
      ['240.0.0.0', 4],
    ];
    return blockedCidrs.some(([base, len]) => inCidr4(n, base, len));
  }

  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // fc00::/7 (Unique local address)
    if (/^f[cd][0-9a-f]{2}:/i.test(ip) || /^f[cd][0-9a-f]{2}$/i.test(ip)) return true;
    // fe80::/10 (Link-local)
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
    // ff00::/8 (Multicast)
    if (/^ff[0-9a-f]{2}:/i.test(ip)) return true;
    // 2001:db8::/32 (Documentation)
    if (/^2001:0?db8:/i.test(ip)) return true;
    return false;
  }

  return true;
}

export function validateExternalUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new UnsafeUrlError('Please provide a valid HTTP or HTTPS URL.');
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 4096) {
    throw new UnsafeUrlError('URL exceeds maximum supported length.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UnsafeUrlError('Invalid URL format. Include http:// or https://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError('Only http:// and https:// links are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError('URLs with embedded credentials are not permitted.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    throw new UnsafeUrlError('URL is missing a hostname.');
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new UnsafeUrlError('Access to local or internal hosts is blocked.', 403);
  }

  if (net.isIP(host) && isBlockedIp(host)) {
    throw new UnsafeUrlError('Access to private or loopback IP addresses is blocked.', 403);
  }

  return parsed;
}

const safeLookup: LookupFunction = (hostname, options, callback) => {
  const hostClean = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(hostClean)) {
    if (isBlockedIp(hostClean)) {
      callback(new UnsafeUrlError('Blocked IP address.', 403), '', 4);
      return;
    }
    const family = net.isIP(hostClean);
    if (options && options.all) {
      callback(null, [{ address: hostClean, family }] as unknown as string, family);
    } else {
      callback(null, hostClean, family);
    }
    return;
  }

  dns.lookup(hostClean, { all: true, verbatim: true }, (err, addresses) => {
    if (err) {
      callback(err, '', 4);
      return;
    }
    if (!addresses || addresses.length === 0) {
      callback(new Error(`Unable to resolve host: ${hostClean}`), '', 4);
      return;
    }

    for (const entry of addresses) {
      if (isBlockedIp(entry.address)) {
        callback(
          new UnsafeUrlError('Host resolves to a restricted private or loopback address.', 403),
          '',
          4
        );
        return;
      }
    }

    if (options && options.all) {
      callback(null, addresses as unknown as string, addresses[0].family);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

export interface SafeRequestOptions {
  method: 'HEAD' | 'GET';
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
}

export interface SafeResponseResult {
  res: http.IncomingMessage;
  req: http.ClientRequest;
  finalUrl: string;
  redirectCount: number;
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export function safeHttpRequest(
  initialUrl: string,
  options: SafeRequestOptions
): Promise<SafeResponseResult> {
  const maxRedirects = options.maxRedirects ?? 6;
  const timeoutMs = options.timeoutMs ?? 20000;

  return new Promise((resolve, reject) => {
    let settled = false;

    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const doRequest = (currentUrl: string, redirectCount: number, method: 'HEAD' | 'GET') => {
      let parsed: URL;
      try {
        parsed = validateExternalUrl(currentUrl);
      } catch (err) {
        finishError(err);
        return;
      }

      if (options.signal?.aborted) {
        finishError(new Error('Request aborted'));
        return;
      }

      const client = parsed.protocol === 'https:' ? https : http;
      const reqHeaders: Record<string, string> = {
        'User-Agent': 'ConduitDownloadEngine/1.0 (+Mozilla/5.0 compatible)',
        Accept: '*/*',
        ...(options.headers || {}),
      };

      const req = client.request(
        parsed,
        {
          method,
          headers: reqHeaders,
          lookup: safeLookup,
          timeout: timeoutMs,
        },
        (res) => {
          const statusCode = res.statusCode ?? 0;
          const location = res.headers.location;

          if (REDIRECT_CODES.has(statusCode) && location) {
            res.resume();
            if (redirectCount >= maxRedirects) {
              finishError(new UnsafeUrlError(`Too many redirects (exceeded ${maxRedirects}).`, 502));
              return;
            }
            let nextUrl: string;
            try {
              nextUrl = new URL(location, parsed.toString()).toString();
            } catch {
              finishError(new UnsafeUrlError('Invalid redirect location returned by remote host.', 502));
              return;
            }
            const nextMethod: 'HEAD' | 'GET' = statusCode === 303 ? 'GET' : method;
            doRequest(nextUrl, redirectCount + 1, nextMethod);
            return;
          }

          if (settled) {
            res.destroy();
            return;
          }
          settled = true;
          resolve({
            res,
            req,
            finalUrl: parsed.toString(),
            redirectCount,
          });
        }
      );

      const onAbort = () => {
        req.destroy(new Error('Request aborted'));
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => {
          options.signal?.removeEventListener('abort', onAbort);
        });
      }

      req.on('timeout', () => {
        req.destroy(new Error('Connection timed out waiting for remote host.'));
      });

      req.on('error', (err) => {
        finishError(err);
      });

      req.end();
    };

    doRequest(initialUrl, 0, options.method);
  });
}

export function sanitizeFilename(raw: string): string {
  let cleaned = raw;
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep original if percent-encoding is malformed
  }
  // Strip any directory paths & control characters
  cleaned = cleaned
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\]+/g, ' ')
    .replace(/[<>:"|?*]/g, '_')
    .trim();

  // Remove leading dots to avoid hidden filenames
  cleaned = cleaned.replace(/^\.+/, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    cleaned = 'download';
  }
  if (cleaned.length > 180) {
    const extIdx = cleaned.lastIndexOf('.');
    if (extIdx > 0 && cleaned.length - extIdx <= 12) {
      const ext = cleaned.slice(extIdx);
      cleaned = cleaned.slice(0, 180 - ext.length) + ext;
    } else {
      cleaned = cleaned.slice(0, 180);
    }
  }
  return cleaned;
}

export function extractFilename(
  contentDisposition: string | undefined,
  finalUrl: string,
  mimeType: string
): string {
  if (contentDisposition) {
    // RFC 5987 filename*=UTF-8''...
    const extMatch = contentDisposition.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\r\n]+)/i);
    if (extMatch && extMatch[1]) {
      const val = extMatch[1].trim().replace(/^"|"$/g, '');
      const sanitized = sanitizeFilename(val);
      if (sanitized && sanitized !== 'download') return sanitized;
    }
    const quotedMatch = contentDisposition.match(/filename\s*=\s*"([^"\r\n]+)"/i);
    if (quotedMatch && quotedMatch[1]) {
      const sanitized = sanitizeFilename(quotedMatch[1]);
      if (sanitized && sanitized !== 'download') return sanitized;
    }
    const bareMatch = contentDisposition.match(/filename\s*=\s*([^;\r\n]+)/i);
    if (bareMatch && bareMatch[1]) {
      const sanitized = sanitizeFilename(bareMatch[1].trim());
      if (sanitized && sanitized !== 'download') return sanitized;
    }
  }

  try {
    const parsed = new URL(finalUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      return sanitizeFilename(last);
    }
    const fallbackHost = parsed.hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
    const ext = guessExtension(mimeType);
    return sanitizeFilename(`${fallbackHost}${ext}`);
  } catch {
    return `download${guessExtension(mimeType)}`;
  }
}

function guessExtension(mimeType: string): string {
  const mime = mimeType.toLowerCase().split(';')[0].trim();
  const map: Record<string, string> = {
    'application/pdf': '.pdf',
    'application/zip': '.zip',
    'application/gzip': '.gz',
    'application/x-tar': '.tar',
    'application/json': '.json',
    'application/octet-stream': '.bin',
    'application/vnd.apple.mpegurl': '.m3u8',
    'application/x-mpegurl': '.m3u8',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'text/plain': '.txt',
    'text/csv': '.csv',
    'text/html': '.html',
  };
  return map[mime] || '';
}

export function parseContentRangeTotal(contentRange: string | undefined): number | null {
  if (!contentRange) return null;
  const match = contentRange.match(/bytes\s+\d+-\d+\/(\d+|\*)/i);
  if (!match || match[1] === '*') return null;
  const total = Number.parseInt(match[1], 10);
  return Number.isFinite(total) && total >= 0 ? total : null;
}

export function readStreamSnippet(
  res: http.IncomingMessage,
  maxBytes: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    };

    res.on('data', (chunk: Buffer) => {
      if (done) return;
      chunks.push(chunk);
      total += chunk.length;
      if (total >= maxBytes) {
        done = true;
        res.destroy();
        resolve(Buffer.concat(chunks).subarray(0, maxBytes));
      }
    });
    res.on('end', finish);
    res.on('close', finish);
    res.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

export function isHlsMimeOrUrl(url: string, mimeType: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  if (
    lowerMime.includes('mpegurl') ||
    lowerMime.includes('vnd.apple.mpegurl') ||
    lowerMime.includes('x-mpegurl')
  ) {
    return true;
  }
  try {
    const path = new URL(url).pathname.toLowerCase();
    return path.endsWith('.m3u8') || path.endsWith('.m3u');
  } catch {
    return /\.m3u8(\?|$)/i.test(url);
  }
}
