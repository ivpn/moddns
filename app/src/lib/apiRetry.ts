import { AxiosError } from "axios";

export const RETRY_DELAY_MS = 1000;
export const READ_TIMEOUT_MS = 10_000;

export function errorStatus(error: unknown): number | undefined {
  const err = error as Record<string, unknown> | null | undefined;
  const status = (err?.response as Record<string, unknown> | undefined)?.status ?? err?.status;
  return typeof status === "number" ? status : undefined;
}

const NO_ANSWER_CODES = new Set(["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT"]);

// A request that got no answer (network error, timeout) or a 5xx may succeed if sent again.
export function isTransientError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status !== undefined) return status >= 500;
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && NO_ANSWER_CODES.has(code);
}

// Runs a read and repeats it once after a transient failure. Only for idempotent requests.
export async function withTransientRetry<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (!isTransientError(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return request();
  }
}

// Request options that let withReadTimeout cancel the read and see its download progress.
export interface ReadOptions {
  signal: AbortSignal;
  onDownloadProgress: () => void;
}

// Ends a read as a timeout (ETIMEDOUT) when nothing arrives for `ms`: no answer, or a download that stalls.
// Each received part of the response restarts the wait, so a slow but steady download completes.
export function withReadTimeout<T>(request: (options: ReadOptions) => Promise<T>, ms = READ_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail: (error: AxiosError) => void = () => undefined;
  const timeout = new Promise<never>((_, reject) => { fail = reject; });
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      controller.abort();
      fail(new AxiosError(`timeout of ${ms}ms exceeded`, AxiosError.ETIMEDOUT));
    }, ms);
  };
  wait();
  return Promise.race([request({ signal: controller.signal, onDownloadProgress: wait }), timeout])
    .finally(() => clearTimeout(timer));
}

// An idempotent read with a timeout per attempt and one retry after a transient failure.
export function readWithRetry<T>(request: (options: ReadOptions) => Promise<T>): Promise<T> {
  return withTransientRetry(() => withReadTimeout(request));
}
