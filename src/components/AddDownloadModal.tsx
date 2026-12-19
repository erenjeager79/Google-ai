import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  FileText,
  Link2,
  Loader2,
  Search,
  Upload,
  X,
} from 'lucide-react';
import type { HlsParsedManifest, HlsVariant, ProbeResult } from '../types.ts';
import type { EnqueueOptions } from '../engine/downloadEngine.ts';
import {
  formatBitrate,
  formatBytes,
  formatDuration,
  isValidHttpUrl,
  normalizeExpectedHash,
  parseBatchInput,
} from '../utils/format.ts';

type ModalTab = 'single' | 'batch';

interface BatchRow {
  id: string;
  url: string;
  customFilename?: string;
  selected: boolean;
  status: 'idle' | 'probing' | 'ready' | 'error';
  probe?: ProbeResult;
  hlsMedia?: HlsParsedManifest;
  selectedVariant?: HlsVariant;
  error?: string;
}

interface AddDownloadModalProps {
  open: boolean;
  initialTab?: ModalTab;
  defaultThreads: number;
  onClose: () => void;
  onEnqueue: (options: EnqueueOptions) => Promise<void>;
}

async function probeUrl(url: string): Promise<ProbeResult> {
  const res = await fetch('/api/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  const data = (await res.json()) as ProbeResult & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Inspection failed (HTTP ${res.status})`);
  }
  return data;
}

async function parseHlsUrl(url: string): Promise<HlsParsedManifest> {
  const res = await fetch('/api/hls/parse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  const data = (await res.json()) as HlsParsedManifest & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Playlist parse failed (HTTP ${res.status})`);
  }
  return data;
}

export function AddDownloadModal({
  open,
  initialTab = 'single',
  defaultThreads,
  onClose,
  onEnqueue,
}: AddDownloadModalProps) {
  const [tab, setTab] = useState<ModalTab>(initialTab);

  // Single link state
  const [urlInput, setUrlInput] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [filename, setFilename] = useState('');
  const [threads, setThreads] = useState(defaultThreads);
  const [expectedHash, setExpectedHash] = useState('');
  const [hashError, setHashError] = useState<string | null>(null);
  const [selectedVariantUrl, setSelectedVariantUrl] = useState<string>('');
  const [hlsMedia, setHlsMedia] = useState<HlsParsedManifest | null>(null);
  const [loadingVariant, setLoadingVariant] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Batch import state
  const [batchText, setBatchText] = useState('');
  const [batchRows, setBatchRows] = useState<BatchRow[]>([]);
  const [batchProbing, setBatchProbing] = useState(false);
  const [batchThreads, setBatchThreads] = useState(defaultThreads);
  const [batchInvalidCount, setBatchInvalidCount] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setThreads(defaultThreads);
    setBatchThreads(defaultThreads);
    window.setTimeout(() => {
      if (initialTab === 'single') urlInputRef.current?.focus();
    }, 50);
  }, [open, initialTab, defaultThreads]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const resetSingle = () => {
    setUrlInput('');
    setProbe(null);
    setProbeError(null);
    setFilename('');
    setExpectedHash('');
    setHashError(null);
    setSelectedVariantUrl('');
    setHlsMedia(null);
  };

  const handleInspect = async () => {
    const trimmed = urlInput.trim();
    if (!isValidHttpUrl(trimmed)) {
      setProbeError('Enter a valid URL starting with http:// or https://.');
      return;
    }

    setProbing(true);
    setProbeError(null);
    setProbe(null);
    setHlsMedia(null);
    setSelectedVariantUrl('');

    try {
      const result = await probeUrl(trimmed);
      setProbe(result);
      setFilename(result.filename);

      if (result.detectedType === 'hls' && result.hls) {
        if (result.hls.isMaster && result.hls.variants.length > 0) {
          const top = result.hls.variants[0];
          setSelectedVariantUrl(top.url);
          setLoadingVariant(true);
          try {
            const media = await parseHlsUrl(top.url);
            setHlsMedia(media);
          } catch (err) {
            setProbeError((err as Error).message);
          } finally {
            setLoadingVariant(false);
          }
        } else {
          setHlsMedia(result.hls);
        }
      }
    } catch (err) {
      setProbeError((err as Error).message || 'Unable to inspect this link.');
    } finally {
      setProbing(false);
    }
  };

  const handleSelectVariant = async (variantUrl: string) => {
    setSelectedVariantUrl(variantUrl);
    setLoadingVariant(true);
    setProbeError(null);
    try {
      const media = await parseHlsUrl(variantUrl);
      setHlsMedia(media);
    } catch (err) {
      setProbeError((err as Error).message);
    } finally {
      setLoadingVariant(false);
    }
  };

  const handleSubmitSingle = async (startImmediately: boolean) => {
    if (!probe) return;
    const rawHash = expectedHash.trim();
    let normalizedHash: string | null = null;
    if (rawHash) {
      normalizedHash = normalizeExpectedHash(rawHash);
      if (!normalizedHash) {
        setHashError('SHA-256 checksum must be exactly 64 hexadecimal characters.');
        return;
      }
    }
    setHashError(null);
    setSubmitting(true);

    try {
      const variant = probe.hls?.variants.find((v) => v.url === selectedVariantUrl);
      await onEnqueue({
        probe,
        filename: filename.trim() || probe.filename,
        threadCount: probe.detectedType === 'http' && !probe.acceptRanges ? 1 : threads,
        expectedSha256: normalizedHash,
        startImmediately,
        selectedHlsVariant: variant,
        hlsMediaManifest: hlsMedia || undefined,
      });
      resetSingle();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleBatchInspect = async () => {
    const parsed = parseBatchInput(batchText);
    const valid = parsed.filter((p) => p.valid);
    const invalidCount = parsed.length - valid.length;
    setBatchInvalidCount(invalidCount);

    if (valid.length === 0) {
      setBatchRows([]);
      return;
    }

    const initial: BatchRow[] = valid.map((p) => ({
      id: p.id,
      url: p.url,
      customFilename: p.customFilename,
      selected: true,
      status: 'probing',
    }));
    setBatchRows(initial);
    setBatchProbing(true);

    let cursor = 0;
    const workers = Math.min(4, initial.length);
    const runWorker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= initial.length) return;
        const row = initial[idx];
        try {
          const result = await probeUrl(row.url);
          let media: HlsParsedManifest | undefined;
          let selectedVariant: HlsVariant | undefined;

          if (result.detectedType === 'hls' && result.hls) {
            if (result.hls.isMaster && result.hls.variants.length > 0) {
              selectedVariant = result.hls.variants[0];
              media = await parseHlsUrl(selectedVariant.url);
            } else {
              media = result.hls;
            }
          }

          setBatchRows((prev) =>
            prev.map((item) =>
              item.id === row.id
                ? {
                    ...item,
                    status: 'ready',
                    probe: result,
                    hlsMedia: media,
                    selectedVariant,
                    selected: true,
                  }
                : item
            )
          );
        } catch (err) {
          setBatchRows((prev) =>
            prev.map((item) =>
              item.id === row.id
                ? {
                    ...item,
                    status: 'error',
                    error: (err as Error).message,
                    selected: false,
                  }
                : item
            )
          );
        }
      }
    };

    await Promise.all(Array.from({ length: workers }, () => runWorker()));
    setBatchProbing(false);
  };

  const handleLoadBatchFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setBatchText((prev) => (prev.trim() ? `${prev.trim()}\n${content}` : content));
    };
    reader.readAsText(file);
  };

  const handleEnqueueBatch = async (startImmediately: boolean) => {
    const readySelected = batchRows.filter((r) => r.selected && r.status === 'ready' && r.probe);
    if (readySelected.length === 0) return;
    setSubmitting(true);
    try {
      for (const row of readySelected) {
        if (!row.probe) continue;
        await onEnqueue({
          probe: row.probe,
          filename: row.customFilename || row.probe.filename,
          threadCount:
            row.probe.detectedType === 'http' && !row.probe.acceptRanges ? 1 : batchThreads,
          startImmediately,
          selectedHlsVariant: row.selectedVariant,
          hlsMediaManifest: row.hlsMedia,
        });
      }
      setBatchText('');
      setBatchRows([]);
      setBatchInvalidCount(0);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const readySelectedCount = batchRows.filter((r) => r.selected && r.status === 'ready').length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Add download"
    >
      <div
        className="animate-modal-in flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#141A24] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-4">
            <h2 className="font-display text-[15px] font-semibold tracking-tight text-slate-100">
              Add Download
            </h2>
            <div className="flex items-center gap-0.5 rounded-md bg-[#0B0E14] p-0.5">
              <button
                type="button"
                onClick={() => setTab('single')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  tab === 'single' ? 'bg-[#1D2535] text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Single Link
              </button>
              <button
                type="button"
                onClick={() => setTab('batch')}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  tab === 'batch' ? 'bg-[#1D2535] text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Batch Import
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-md p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {tab === 'single' ? (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="conduit-url-input"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  Source URL (HTTP, HTTPS, or HLS .m3u8)
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Link2 className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                    <input
                      ref={urlInputRef}
                      id="conduit-url-input"
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleInspect();
                        }
                      }}
                      placeholder="https://example.com/archive.tar.gz or stream.m3u8"
                      className="w-full rounded-md border border-white/[0.1] bg-[#0B0E14] py-2 pl-9 pr-3 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-[#38BDF8]/60 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleInspect()}
                    disabled={probing || !urlInput.trim()}
                    className="flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-white/[0.06] px-4 py-2 text-xs font-medium text-slate-100 transition-colors hover:bg-white/[0.1] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
                  >
                    {probing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Search className="h-3.5 w-3.5" />
                    )}
                    {probing ? 'Inspecting' : 'Inspect'}
                  </button>
                </div>
              </div>

              {probeError && (
                <div className="flex items-start gap-2 rounded-md border border-rose-500/25 bg-rose-500/[0.08] px-3.5 py-2.5 text-xs text-rose-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{probeError}</span>
                </div>
              )}

              {probe && (
                <div className="space-y-4 border-t border-white/[0.08] pt-4">
                  {/* Probe summary */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-slate-300">
                      <span className="font-medium text-[#7DD3FC]">
                        {probe.detectedType === 'hls'
                          ? 'HLS Stream'
                          : probe.acceptRanges
                            ? 'HTTP Multi-Part'
                            : 'HTTP Single Stream'}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span className="font-mono tabular-nums">
                        {probe.detectedType === 'hls' && hlsMedia
                          ? `${hlsMedia.segments.length} segments · ${formatDuration(hlsMedia.totalDuration)}`
                          : probe.totalBytes !== null
                            ? formatBytes(probe.totalBytes)
                            : 'Unknown size'}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span className="font-mono text-slate-400">{probe.mimeType}</span>
                    </div>
                    {probe.redirectCount > 0 && (
                      <span className="font-mono text-[11px] text-slate-500">
                        {probe.redirectCount} {probe.redirectCount === 1 ? 'redirect' : 'redirects'}
                      </span>
                    )}
                  </div>

                  {/* Encryption or live HLS warning */}
                  {probe.detectedType === 'hls' && hlsMedia?.isEncrypted && (
                    <div className="flex items-start gap-2 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-xs text-amber-300">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Playlist uses {hlsMedia.encryptionMethod || 'encryption'}. Encrypted segments cannot be decrypted automatically.
                      </span>
                    </div>
                  )}

                  {probe.detectedType === 'hls' && hlsMedia?.isLive && (
                    <div className="flex items-start gap-2 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-xs text-amber-300">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Live playlist detected — Conduit will capture only the segments currently listed in this manifest.
                      </span>
                    </div>
                  )}

                  {/* HLS Master Variant Selector */}
                  {probe.detectedType === 'hls' && probe.hls?.isMaster && probe.hls.variants.length > 0 && (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-300">Quality variant</span>
                        {loadingVariant && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            Reading segments...
                          </span>
                        )}
                      </div>
                      <div className="max-h-36 divide-y divide-white/[0.06] overflow-y-auto rounded-md border border-white/[0.08] bg-[#0B0E14]">
                        {probe.hls.variants.map((variant) => {
                          const selected = variant.url === selectedVariantUrl;
                          return (
                            <button
                              key={variant.url}
                              type="button"
                              onClick={() => void handleSelectVariant(variant.url)}
                              className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs transition-colors ${
                                selected
                                  ? 'bg-[#38BDF8]/[0.12] text-slate-100'
                                  : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                              }`}
                            >
                              <div className="flex items-center gap-2 font-mono tabular-nums">
                                <span className="font-medium text-slate-200">
                                  {variant.resolution || variant.name || 'Variant'}
                                </span>
                                {variant.frameRate && (
                                  <span className="text-slate-500">{variant.frameRate} fps</span>
                                )}
                                {variant.codecs && (
                                  <span className="hidden truncate text-[11px] text-slate-500 sm:inline">
                                    {variant.codecs}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 font-mono tabular-nums text-[11px]">
                                <span>{formatBitrate(variant.bandwidth)}</span>
                                {selected && <Check className="h-3.5 w-3.5 text-[#38BDF8]" />}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Filename & Threads */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_180px]">
                    <div>
                      <label
                        htmlFor="conduit-filename"
                        className="mb-1.5 block text-xs font-medium text-slate-300"
                      >
                        Output filename
                      </label>
                      <input
                        id="conduit-filename"
                        type="text"
                        value={filename}
                        onChange={(e) => setFilename(e.target.value)}
                        className="w-full rounded-md border border-white/[0.1] bg-[#0B0E14] px-3 py-2 text-xs text-slate-100 focus:border-[#38BDF8]/60 focus:outline-none"
                      />
                    </div>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <label htmlFor="conduit-threads" className="font-medium text-slate-300">
                          Threads
                        </label>
                        <span className="font-mono tabular-nums text-[#7DD3FC]">
                          {probe.detectedType === 'http' && !probe.acceptRanges ? 1 : threads}
                        </span>
                      </div>
                      <input
                        id="conduit-threads"
                        type="range"
                        min={1}
                        max={16}
                        disabled={probe.detectedType === 'http' && !probe.acceptRanges}
                        value={probe.detectedType === 'http' && !probe.acceptRanges ? 1 : threads}
                        onChange={(e) => setThreads(Number(e.target.value))}
                        className="console-slider mt-2 w-full disabled:opacity-35"
                      />
                    </div>
                  </div>

                  {/* Expected SHA-256 */}
                  <div>
                    <label
                      htmlFor="conduit-sha256"
                      className="mb-1.5 block text-xs font-medium text-slate-300"
                    >
                      Expected SHA-256 checksum <span className="text-slate-500">(optional)</span>
                    </label>
                    <input
                      id="conduit-sha256"
                      type="text"
                      value={expectedHash}
                      onChange={(e) => setExpectedHash(e.target.value)}
                      spellCheck={false}
                      placeholder="64-character hex digest for automatic verification"
                      className="w-full rounded-md border border-white/[0.1] bg-[#0B0E14] px-3 py-2 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-[#38BDF8]/60 focus:outline-none"
                    />
                    {hashError && <p className="mt-1 text-[11px] text-rose-400">{hashError}</p>}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="conduit-batch-input"
                  className="text-xs font-medium text-slate-300"
                >
                  Paste URLs (one per line, optional <span className="font-mono text-slate-400">url | name</span>)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,.lst,.urls,.csv,.m3u"
                    className="hidden"
                    onChange={(e) => {
                      handleLoadBatchFile(e.target.files?.[0] || null);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/[0.07] whitespace-nowrap shrink-0"
                  >
                    <Upload className="h-3 w-3" />
                    Load .txt
                  </button>
                </div>
              </div>

              <textarea
                id="conduit-batch-input"
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files?.[0];
                  if (file) handleLoadBatchFile(file);
                }}
                rows={5}
                placeholder={'https://example.com/file-one.zip\nhttps://example.com/archive.tar.gz | release.tar.gz\n# Lines starting with # are ignored'}
                className="w-full rounded-md border border-white/[0.1] bg-[#0B0E14] px-3 py-2.5 font-mono text-[11px] leading-relaxed text-slate-200 placeholder:text-slate-600 focus:border-[#38BDF8]/60 focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 text-xs text-slate-400">
                  <span>Threads per link</span>
                  <input
                    type="range"
                    min={1}
                    max={16}
                    value={batchThreads}
                    onChange={(e) => setBatchThreads(Number(e.target.value))}
                    className="console-slider w-24"
                  />
                  <span className="w-5 font-mono tabular-nums text-[#7DD3FC]">{batchThreads}</span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleBatchInspect()}
                  disabled={batchProbing || !batchText.trim()}
                  className="flex items-center gap-1.5 rounded-md border border-white/[0.12] bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/[0.1] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  {batchProbing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileText className="h-3.5 w-3.5" />
                  )}
                  {batchProbing ? 'Inspecting links...' : 'Inspect Links'}
                </button>
              </div>

              {batchInvalidCount > 0 && (
                <p className="text-[11px] text-amber-300">
                  Skipped {batchInvalidCount} invalid {batchInvalidCount === 1 ? 'line' : 'lines'} (only http:// and https:// URLs are supported).
                </p>
              )}

              {batchRows.length > 0 && (
                <div className="max-h-48 divide-y divide-white/[0.06] overflow-y-auto rounded-md border border-white/[0.08] bg-[#0B0E14]">
                  {batchRows.map((row) => (
                    <label
                      key={row.id}
                      className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-white/[0.03]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={row.selected}
                          disabled={row.status !== 'ready'}
                          onChange={(e) =>
                            setBatchRows((prev) =>
                              prev.map((item) =>
                                item.id === row.id ? { ...item, selected: e.target.checked } : item
                              )
                            )
                          }
                          className="h-3.5 w-3.5 accent-[#38BDF8]"
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-200">
                            {row.customFilename || row.probe?.filename || row.url}
                          </div>
                          {row.error && (
                            <div className="truncate text-[11px] text-rose-400">{row.error}</div>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                        {row.status === 'probing' && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
                        )}
                        {row.status === 'ready' && row.probe && (
                          <span>
                            {row.probe.detectedType === 'hls'
                              ? `HLS · ${row.hlsMedia?.segments.length ?? 0} segs`
                              : formatBytes(row.probe.totalBytes)}
                          </span>
                        )}
                        {row.status === 'error' && <span className="text-rose-400">Failed</span>}
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] bg-[#10151D] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3.5 py-1.5 text-xs font-medium text-slate-400 hover:bg-white/[0.05] hover:text-slate-200 whitespace-nowrap shrink-0"
          >
            Cancel
          </button>

          {tab === 'single' ? (
            <>
              <button
                type="button"
                onClick={() => void handleSubmitSingle(false)}
                disabled={!probe || submitting || loadingVariant || (probe.detectedType === 'hls' && !hlsMedia)}
                className="rounded-md border border-white/[0.12] bg-white/[0.04] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Add to Queue
              </button>
              <button
                type="button"
                onClick={() => void handleSubmitSingle(true)}
                disabled={!probe || submitting || loadingVariant || (probe.detectedType === 'hls' && !hlsMedia)}
                className="flex items-center gap-1.5 rounded-md bg-[#38BDF8] px-4 py-1.5 text-xs font-semibold text-[#0B0E14] transition-colors hover:bg-[#7DD3FC] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Start Now
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleEnqueueBatch(false)}
                disabled={readySelectedCount === 0 || submitting || batchProbing}
                className="rounded-md border border-white/[0.12] bg-white/[0.04] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Queue {readySelectedCount > 0 ? `(${readySelectedCount})` : ''}
              </button>
              <button
                type="button"
                onClick={() => void handleEnqueueBatch(true)}
                disabled={readySelectedCount === 0 || submitting || batchProbing}
                className="flex items-center gap-1.5 rounded-md bg-[#38BDF8] px-4 py-1.5 text-xs font-semibold text-[#0B0E14] transition-colors hover:bg-[#7DD3FC] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Start Selected{readySelectedCount > 0 ? ` (${readySelectedCount})` : ''}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
