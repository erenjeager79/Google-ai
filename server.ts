import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import {
  UnsafeUrlError,
  extractFilename,
  isHlsMimeOrUrl,
  parseContentRangeTotal,
  readStreamSnippet,
  safeHttpRequest,
  validateExternalUrl,
} from './server/safeHttp.ts';
import { isM3u8Content, parseHlsManifest } from './src/utils/hls.ts';
import type { HlsParsedManifest, ProbeResult } from './src/types.ts';

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const MAX_HLS_MANIFEST_BYTES = 5 * 1024 * 1024; // 5 MB cap

function sanitizeRangeHeader(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (/^bytes=\d*-\d*$/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function sanitizeIfRangeHeader(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || /[\r\n]/.test(trimmed)) return undefined;
  return trimmed;
}

async function fetchHlsManifest(url: string, signal?: AbortSignal): Promise<{
  finalUrl: string;
  manifest: HlsParsedManifest;
  mimeType: string;
}> {
  const { res, finalUrl } = await safeHttpRequest(url, {
    method: 'GET',
    timeoutMs: 15000,
    headers: {
      Accept: 'application/vnd.apple.mpegurl, application/x-mpegurl, text/plain, */*',
    },
    signal,
  });

  const statusCode = res.statusCode ?? 500;
  if (statusCode < 200 || statusCode >= 300) {
    res.resume();
    throw new Error(`Remote server returned HTTP ${statusCode} while reading playlist.`);
  }

  const mimeType = String(res.headers['content-type'] || 'application/vnd.apple.mpegurl');
  const buf = await readStreamSnippet(res, MAX_HLS_MANIFEST_BYTES);
  const text = buf.toString('utf8');

  if (!isM3u8Content(text)) {
    throw new Error('The URL did not return a valid HLS (#EXTM3U) playlist.');
  }

  const manifest = parseHlsManifest(text, finalUrl);
  return { finalUrl, manifest, mimeType };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  // Lightweight health route
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Probe remote URL capabilities (redirects, filename, size, Accept-Ranges, ETag, HLS)
  app.post('/api/probe', async (req, res) => {
    const rawUrl = req.body?.url;
    try {
      validateExternalUrl(rawUrl);
    } catch (err) {
      const code = err instanceof UnsafeUrlError ? err.statusCode : 400;
      res.status(code).json({ error: (err as Error).message });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      let probeRes = await safeHttpRequest(rawUrl, {
        method: 'HEAD',
        timeoutMs: 12000,
        signal: controller.signal,
      });

      let statusCode = probeRes.res.statusCode ?? 0;
      let headers = probeRes.res.headers;
      let finalUrl = probeRes.finalUrl;
      let redirectCount = probeRes.redirectCount;
      probeRes.res.resume();

      const headLacksInfo =
        statusCode === 405 ||
        statusCode === 403 ||
        statusCode === 400 ||
        statusCode === 501 ||
        statusCode === 0 ||
        (!headers['content-length'] && !headers['accept-ranges']);

      let sniffedBytes: Buffer = Buffer.alloc(0);

      if (headLacksInfo) {
        probeRes = await safeHttpRequest(rawUrl, {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
          timeoutMs: 15000,
          signal: controller.signal,
        });
        statusCode = probeRes.res.statusCode ?? 0;
        headers = probeRes.res.headers;
        finalUrl = probeRes.finalUrl;
        redirectCount = probeRes.redirectCount;

        // Read tiny snippet only if likely HLS or text/unknown
        const ct = String(headers['content-type'] || '');
        if (statusCode >= 200 && statusCode < 300 && (isHlsMimeOrUrl(finalUrl, ct) || ct.includes('text/'))) {
          sniffedBytes = await readStreamSnippet(probeRes.res, 512);
        } else {
          probeRes.res.destroy();
        }
      }

      if (statusCode < 200 || statusCode >= 400) {
        res.status(502).json({
          error: `Remote server responded with HTTP ${statusCode}.`,
          statusCode,
        });
        return;
      }

      const rawMime = String(headers['content-type'] || 'application/octet-stream');
      const mimeType = rawMime.split(';')[0].trim() || 'application/octet-stream';
      const contentDisposition = headers['content-disposition']
        ? String(headers['content-disposition'])
        : undefined;

      const contentRange = headers['content-range'] ? String(headers['content-range']) : undefined;
      const contentLengthHeader = headers['content-length']
        ? Number.parseInt(String(headers['content-length']), 10)
        : NaN;

      let totalBytes: number | null = parseContentRangeTotal(contentRange);
      if (totalBytes === null && statusCode !== 206 && Number.isFinite(contentLengthHeader) && contentLengthHeader >= 0) {
        totalBytes = contentLengthHeader;
      }

      const acceptRangesHeader = String(headers['accept-ranges'] || '').toLowerCase();
      const acceptRanges = statusCode === 206 || acceptRangesHeader.includes('bytes');
      const etag = headers.etag ? String(headers.etag) : null;
      const lastModified = headers['last-modified'] ? String(headers['last-modified']) : null;

      const sniffText = sniffedBytes.toString('utf8');
      const detectedHls = isHlsMimeOrUrl(finalUrl, mimeType) || isM3u8Content(sniffText);

      let hls: HlsParsedManifest | undefined;
      if (detectedHls) {
        try {
          const parsed = await fetchHlsManifest(finalUrl, controller.signal);
          hls = parsed.manifest;
        } catch {
          // Return probe metadata even if playlist parsing fails so user sees the error clearly
        }
      }

      const filename = extractFilename(contentDisposition, finalUrl, mimeType);

      const result: ProbeResult = {
        url: rawUrl,
        finalUrl,
        filename,
        mimeType,
        totalBytes: detectedHls ? null : totalBytes,
        acceptRanges: detectedHls ? false : acceptRanges,
        etag,
        lastModified,
        detectedType: detectedHls && hls ? 'hls' : 'http',
        statusCode,
        redirectCount,
        hls,
      };

      res.json(result);
    } catch (err) {
      const code = err instanceof UnsafeUrlError ? err.statusCode : 502;
      res.status(code).json({ error: (err as Error).message || 'Failed to inspect URL.' });
    }
  });

  // Fetch & parse an HLS playlist (master or media variant)
  app.post('/api/hls/parse', async (req, res) => {
    const rawUrl = req.body?.url;
    try {
      validateExternalUrl(rawUrl);
    } catch (err) {
      const code = err instanceof UnsafeUrlError ? err.statusCode : 400;
      res.status(code).json({ error: (err as Error).message });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const { manifest } = await fetchHlsManifest(rawUrl, controller.signal);
      res.json(manifest);
    } catch (err) {
      const code = err instanceof UnsafeUrlError ? err.statusCode : 502;
      res.status(code).json({ error: (err as Error).message || 'Failed to parse HLS playlist.' });
    }
  });

  // Streaming byte-range proxy with zero full-file RAM buffering
  app.get('/api/proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    try {
      validateExternalUrl(rawUrl);
    } catch (err) {
      const code = err instanceof UnsafeUrlError ? err.statusCode : 400;
      res.status(code).json({ error: (err as Error).message });
      return;
    }

    const upstreamHeaders: Record<string, string> = {};
    const range =
      sanitizeRangeHeader(req.headers.range) || sanitizeRangeHeader(req.query.range);
    if (range) {
      upstreamHeaders.Range = range;
    }
    const ifRange =
      sanitizeIfRangeHeader(req.headers['if-range']) || sanitizeIfRangeHeader(req.query.ifRange);
    if (ifRange && range) {
      upstreamHeaders['If-Range'] = ifRange;
    }

    const controller = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    res.on('close', onClientClose);

    try {
      const { res: upstreamRes, req: upstreamReq } = await safeHttpRequest(rawUrl, {
        method: 'GET',
        headers: upstreamHeaders,
        timeoutMs: 30000,
        signal: controller.signal,
      });

      const statusCode = upstreamRes.statusCode ?? 502;
      res.status(statusCode);

      // Copy safe transfer headers only
      const passHeaders = [
        'content-type',
        'content-length',
        'content-range',
        'accept-ranges',
        'etag',
        'last-modified',
      ];
      for (const name of passHeaders) {
        const val = upstreamRes.headers[name];
        if (val !== undefined) {
          res.setHeader(name, val);
        }
      }

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      upstreamRes.on('error', () => {
        if (!res.headersSent) {
          res.status(502).json({ error: 'Upstream stream error.' });
        } else {
          res.destroy();
        }
      });

      res.on('close', () => {
        upstreamRes.destroy();
        upstreamReq.destroy();
      });

      upstreamRes.pipe(res);
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (controller.signal.aborted) {
        return;
      }
      const code = err instanceof UnsafeUrlError ? err.statusCode : 502;
      res.status(code).json({ error: (err as Error).message || 'Proxy transfer failed.' });
    }
  });

  // Mount Vite middleware in development or static dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Conduit server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
