import { assertAllowedApiUrl } from "./security";
import { startMicrosoftTrace, type RequestTrace } from "./troubleshootingNetwork";

// Keep the deadline alive until the response body has been consumed. Fetch
// resolves at headers; clearing its timer there leaves JSON/error reads stuck.
export async function fetchMicrosoftApi<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  readResponse: (response: Response) => Promise<T>,
  parentSignal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  context?: RequestTrace
): Promise<T> {
  assertAllowedApiUrl(url);
  const canceledMessage = "Microsoft API request was canceled because the refresh deadline expired.";
  if (parentSignal?.aborted) throw new Error(canceledMessage);
  const controller = new AbortController();
  const finish = startMicrosoftTrace(url, init.method, context);
  let status: number | undefined;
  let cancellation: "canceled" | "timeout" | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let cancelFromParent: () => void = () => undefined;
  const deadline = new Promise<never>((_, reject) => {
    const cancel = (message: string) => {
      cancellation ??= message === canceledMessage ? "canceled" : "timeout";
      reject(new Error(message));
      controller.abort();
    };
    cancelFromParent = () => cancel(canceledMessage);
    parentSignal?.addEventListener("abort", cancelFromParent, { once: true });
    timeout = setTimeout(() => cancel(`Microsoft API request timed out after ${Math.ceil(timeoutMs / 1000)} seconds.`), timeoutMs);
  });
  try {
    const result = await Promise.race([
      (async () => {
        const response = await fetchImpl(url, {
          ...init,
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: controller.signal
        });
        status = response.status;
        return readResponse(response);
      })(),
      deadline
    ]);
    finish?.(status && status >= 300 ? "httpError" : "success", status, result);
    return result;
  } catch (error) {
    finish?.(cancellation ?? (!status ? "network" : status >= 300 ? "httpError" : "invalidResponse"), status);
    throw error;
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener("abort", cancelFromParent);
  }
}
