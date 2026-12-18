import { createHash } from 'node:crypto';
import type { ReadableStreamDefaultReader } from 'node:stream/web';

/**
 * Bounded retrieval (Spec §13.1): each logical source operation gets at most three
 * charged attempts including the first, each capped at 20 seconds and shortened by
 * the caller's remaining time. Only transient failures (network errors, 429, 502–504)
 * are retried; configuration and auth errors are not.
 */

export const SOURCE_TIMEOUT_MS = 20_000;
export const MAX_ATTEMPTS = 3;

export interface FetchAttempt {
  at: string;
  outcome: string;
}

export interface FetchedBytes {
  status: number;
  raw: Buffer;
  sha256: string;
  retrievedAt: string;
  attempts: FetchAttempt[];
}

export class SourceError extends Error {
  readonly attempts: FetchAttempt[];
  readonly retryable: boolean;
  constructor(message: string, attempts: FetchAttempt[], retryable: boolean) {
    super(message);
    this.name = 'SourceError';
    this.attempts = attempts;
    this.retryable = retryable;
  }
}

export function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

// Shared only by callers opting into the same opaque provider/client scope.
// A delay is an admission check, never a long sleep occupying a worker.
const blockedUntil = new Map<string, number>();
const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, delay);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    if (signal.aborted) done();
    else signal.addEventListener('abort', done, { once: true });
  });
}

function providerBackoff(scope: string, response: Response) {
  const now = Date.now();
  const header = response.headers.get('retry-after')?.trim() ?? '';
  const delay = /^\d+$/.test(header)
    ? Number(header) * 1000
    : /^[a-z]{3}, \d{2} [a-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/i.test(header)
      ? Date.parse(header) - now
      : 0;
  if (response.status !== 429 && !(delay > 0)) return;
  // Keep the previous one-second minimum if the limit has no usable expiry.
  // Prune old scopes on writes without creating a timer per credential.
  for (const [key, until] of blockedUntil)
    if (until <= now) blockedUntil.delete(key);
  const until = Math.max(
    blockedUntil.get(scope) ?? 0,
    now + Math.min(MAX_BACKOFF_MS, Math.max(delay || 0, 1000)),
  );
  blockedUntil.set(scope, until);
  return until;
}

export async function boundedFetch(
  url: string,
  options: {
    headers?: Record<string, string>;
    method?: 'GET' | 'POST';
    body?: string;
    signal: AbortSignal;
    /** Printed instead of the URL in errors (hides credentials in paths). */
    label: string;
    timeoutMs?: number;
    deadlineMs?: number;
    /** A non-secret identifier shared by requests using one provider quota. */
    retryScope?: string;
    /** Optional decoded-byte bound enforced while reading the response stream. */
    maxBytes?: number;
  },
): Promise<FetchedBytes> {
  const attempts: FetchAttempt[] = [];
  const deadline = options.deadlineMs ?? Infinity;
  const expired = () =>
    new SourceError(`${options.label}: deadline exceeded`, attempts, false);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (options.signal.aborted) {
      throw new SourceError(`${options.label}: cancelled`, attempts, false);
    }
    const now = Date.now();
    if (!(deadline > now)) throw expired();
    const until = options.retryScope && blockedUntil.get(options.retryScope);
    if (until && until > now)
      throw new SourceError(
        `${options.label}: provider unavailable until ${new Date(until).toISOString()}`,
        attempts,
        true,
      );
    const at = new Date(now).toISOString();
    const timeout = AbortSignal.timeout(
      Math.min(options.timeoutMs ?? SOURCE_TIMEOUT_MS, deadline - now),
    );
    try {
      const response = await fetch(url, {
        method: options.method ?? 'GET',
        ...(options.headers === undefined ? {} : { headers: options.headers }),
        ...(options.body === undefined ? {} : { body: options.body }),
        signal: AbortSignal.any([options.signal, timeout]),
      });
      if (options.retryScope && RETRYABLE_STATUS.has(response.status)) {
        const retryAt = providerBackoff(options.retryScope, response);
        if (retryAt) {
          // Apply the provider's limit as soon as headers arrive. The error
          // body is unnecessary and could contain sensitive request details.
          void response.body?.cancel().catch(() => undefined);
          attempts.push({ at, outcome: `HTTP ${response.status}` });
          throw new SourceError(
            `${options.label}: HTTP ${response.status}. Retry after ${new Date(retryAt).toISOString()}`,
            attempts,
            true,
          );
        }
      }
      let raw: Buffer;
      if (options.maxBytes !== undefined) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = response.body?.getReader() as
          ReadableStreamDefaultReader<Uint8Array> | undefined;
        if (reader) {
          try {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done) break;
              size += chunk.value.byteLength;
              if (size > options.maxBytes) {
                await reader.cancel();
                attempts.push({ at, outcome: 'response_too_large' });
                throw new SourceError(
                  `${options.label}: response exceeds ${options.maxBytes} bytes.`,
                  attempts,
                  false,
                );
              }
              chunks.push(chunk.value);
            }
          } finally {
            reader.releaseLock();
          }
        }
        raw = Buffer.concat(chunks, size);
      } else raw = Buffer.from(await response.arrayBuffer());
      options.signal.throwIfAborted();
      if (Date.now() >= deadline) {
        attempts.push({ at, outcome: 'deadline exceeded' });
        throw expired();
      }
      if (response.ok) {
        attempts.push({ at, outcome: `HTTP ${response.status}` });
        return {
          status: response.status,
          raw,
          sha256: sha256(raw),
          retrievedAt: new Date().toISOString(),
          attempts,
        };
      }
      attempts.push({ at, outcome: `HTTP ${response.status}` });
      if (!RETRYABLE_STATUS.has(response.status) || attempt === MAX_ATTEMPTS) {
        throw new SourceError(
          `${options.label}: HTTP ${response.status} ${raw.toString('utf8').slice(0, 160)}`,
          attempts,
          RETRYABLE_STATUS.has(response.status),
        );
      }
    } catch (error) {
      if (error instanceof SourceError) throw error;
      const reason = timeout.aborted
        ? 'timed out'
        : error instanceof Error
          ? error.message
          : String(error);
      attempts.push({ at, outcome: reason });
      if (options.signal.aborted)
        throw new SourceError(`${options.label}: cancelled`, attempts, false);
      if (Date.now() >= deadline) throw expired();
      if (attempt === MAX_ATTEMPTS) {
        throw new SourceError(`${options.label}: ${reason}`, attempts, true);
      }
    }
    // Backoff consumes the same budget as the attempts (1 s, then 2 s).
    const delay = attempt * 1000;
    if (Date.now() + delay >= deadline) throw expired();
    await waitForRetry(delay, options.signal);
  }
  throw new SourceError(`${options.label}: no attempt made`, attempts, false);
}
