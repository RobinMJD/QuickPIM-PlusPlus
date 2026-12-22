import { MicrosoftApiError } from "./microsoftApiError";
import { isTransientMicrosoftFailure } from "./requestOutcome";
import { sanitizeErrorMessage } from "./security";
import { captureDecisionTrace, traceReadWait, type TraceSubject } from "./troubleshootingNetwork";

const RETRY_DELAY_MS = 250;
const MAX_INLINE_WAIT_MS = 5_000;
const MAX_RETRIES_IN_FLIGHT = 3;
const MAX_BACKOFFS = 128;
const retryAt = new Map<string, number>();
type ReadScope = { url: string; token: string; subject?: TraceSubject };
let running = 0;
const waiting: Array<() => void> = [];

// A long Retry-After means no inline retry. Never shorten the server's delay.
function retryDelay(raw?: string | null, now = Date.now()): number {
  const value = raw?.trim();
  if (!value) return RETRY_DELAY_MS;
  const delay = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - now;
  return Number.isNaN(delay) ? RETRY_DELAY_MS : Math.max(RETRY_DELAY_MS, delay);
}

export function getReadRetryDelay(raw?: string | null, now = Date.now()): number | undefined {
  const delay = retryDelay(raw, now);
  return delay <= MAX_INLINE_WAIT_MS ? delay : undefined;
}

// Keep cooldowns in worker memory only. Neither bearer tokens nor Graph
// continuation URLs are retained. The normal unthrottled path skips hashing.
async function readKey({ url, token }: ReadScope): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([url, token]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return String.fromCharCode(...new Uint8Array(digest));
}

export async function readBackoffMs(scope: ReadScope): Promise<number> {
  if (!retryAt.size) return 0;
  const key = await readKey(scope);
  const remaining = (retryAt.get(key) || 0) - Date.now();
  if (remaining <= 0) retryAt.delete(key);
  return Math.max(0, remaining);
}

export async function rememberReadBackoff(error: unknown, scope: ReadScope): Promise<void> {
  if (!(error instanceof MicrosoftApiError) || !error.retryAfter || (error.status !== 429 && error.status < 500)) return;
  const key = await readKey(scope);
  const now = Date.now();
  for (const [id, deadline] of retryAt) if (deadline <= now) retryAt.delete(id);
  if (retryAt.size >= MAX_BACKOFFS) retryAt.delete(retryAt.keys().next().value!);
  retryAt.set(key, Math.max(retryAt.get(key) || 0, now + retryDelay(error.retryAfter, now)));
}

export async function readWithBackoff<T>(scope: ReadScope, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const report = captureDecisionTrace();
  const remaining = await readBackoffMs(scope);
  if (remaining) {
    report(() => traceReadWait(scope.url, "cooldown", remaining, scope.subject));
    throw new MicrosoftApiError(`Microsoft asked to wait. Try again in ${Math.ceil(remaining / 1000)} seconds.`, 429);
  }
  return retryRead(async () => {
    try {
      return await operation();
    } catch (error) {
      await rememberReadBackoff(error, scope);
      throw error;
    }
  }, signal, scope.url, scope.subject, report);
}

export async function retryRead<T>(
  operation: () => Promise<T>, signal?: AbortSignal, url?: string, subject?: TraceSubject, report = captureDecisionTrace()
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    return retryFailedRead(error, operation, signal, url, subject, report);
  }
}

export async function retryFailedRead<T>(
  error: unknown, operation: () => Promise<T>, signal?: AbortSignal, url?: string, subject?: TraceSubject,
  report = captureDecisionTrace()
): Promise<T> {
  const transient = error instanceof MicrosoftApiError
    ? error.status >= 500 || [408, 425, 429].includes(error.status)
    : isTransientMicrosoftFailure(sanitizeErrorMessage(error));
  const delay = getReadRetryDelay(error instanceof MicrosoftApiError ? error.retryAfter : undefined);
  if (transient && !signal?.aborted) {
    report(() => {
      if (delay !== undefined) traceReadWait(url, "retry", delay, subject);
      else if (error instanceof MicrosoftApiError) traceReadWait(url, "cooldown", retryDelay(error.retryAfter), subject);
    });
  }
  if (!transient || delay === undefined || signal?.aborted) throw error;
  await new Promise((resolve) => setTimeout(resolve, delay));
  if (signal?.aborted) throw error;
  if (running >= MAX_RETRIES_IN_FLIGHT) await new Promise<void>((resume) => waiting.push(resume));
  else running++;
  try {
    if (signal?.aborted) throw error;
    return await operation();
  } finally {
    const resume = waiting.shift();
    if (resume) resume();
    else running--;
  }
}
