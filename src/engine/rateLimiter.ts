/**
 * Shared token-bucket bandwidth limiter that smoothly throttles all active
 * download threads across HTTP and HLS transfers.
 */
export class TokenBucketLimiter {
  private limitBps = 0; // 0 = unlimited
  private tokens = 0;
  private lastRefill = performance.now();

  setLimitBps(bps: number): void {
    const clean = Number.isFinite(bps) && bps > 0 ? bps : 0;
    this.limitBps = clean;
    this.tokens = clean > 0 ? Math.min(this.tokens, clean) : 0;
    this.lastRefill = performance.now();
  }

  getLimitBps(): number {
    return this.limitBps;
  }

  async consume(bytes: number, signal?: AbortSignal): Promise<void> {
    if (this.limitBps <= 0 || bytes <= 0) return;

    let remaining = bytes;
    while (remaining > 0) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const now = performance.now();
      const elapsedSec = Math.max(0, (now - this.lastRefill) / 1000);
      this.lastRefill = now;

      // Allow a brief burst of up to 0.5s worth of tokens (min 32 KB)
      const burstCap = Math.max(32 * 1024, this.limitBps * 0.5);
      this.tokens = Math.min(burstCap, this.tokens + elapsedSec * this.limitBps);

      if (this.tokens >= remaining) {
        this.tokens -= remaining;
        return;
      }

      if (this.tokens > 0) {
        remaining -= this.tokens;
        this.tokens = 0;
      }

      const waitMs = Math.max(12, Math.min(250, (remaining / this.limitBps) * 1000));
      await sleepWithAbort(waitMs, signal);
    }
  }
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
