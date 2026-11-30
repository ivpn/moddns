export const RETRY_DELAY_MS = 1000;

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
