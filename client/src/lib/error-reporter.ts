/** Small client-side helpers for the error boundary. */
const RELOAD_KEY = "wbp-chunk-reload";

export function isChunkLoadError(error: Error | null | undefined): boolean {
  return !!error && /dynamically imported module|Loading chunk|Importing a module script failed/i.test(error.message || "");
}

/** Reload once a minute at most, so a broken deploy cannot loop. */
export function handleChunkLoadError(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** No collection endpoint exists yet, so errors stay in the browser console. */
export function reportClientError(report: { kind: string; message: string; stack?: string; componentStack?: string }) {
  console.error(`[${report.kind}] ${report.message}`, report.stack || "", report.componentStack || "");
}
