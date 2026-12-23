// A tab left open across a new release asks for script files that no longer exist (the server answers
// with an HTML "not found" page). Re-rendering can never fix that; only loading the page again can.
const STALE_BUILD_PATTERNS = [
  /loading chunk [\w-]+ failed/i,
  /loading css chunk/i,
  /failed to load chunk/i, // Turbopack's wording
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /unexpected token '?<'?/i,
  /failed to load script/i,
];

export function isStaleBuildError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === 'ChunkLoadError') return true;
  return typeof message === 'string' && STALE_BUILD_PATTERNS.some(p => p.test(message));
}

const RELOADED_AT_KEY = 'stale_build_reloaded_at';
const RELOAD_GAP_MS = 5 * 60 * 1000;

/**
 * Loads the page again by itself when a script file from an old release is missing. At most once in five minutes, so a file that
 * stays broken cannot loop, and only when the server answers, so a dropped connection does not swap the app for a browser error page.
 */
export async function reloadOnceForStaleBuild(error: unknown, cancelled: () => boolean = () => false): Promise<boolean> {
  if (!isStaleBuildError(error)) return false;
  try {
    const recently = () => Date.now() - Number(sessionStorage.getItem(RELOADED_AT_KEY) || 0) < RELOAD_GAP_MS;
    if (recently()) return false;
    const res = await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' });
    // Asked again after the wait: the person may have left the error screen, or another call may have just reloaded.
    if (!res.ok || cancelled() || recently()) return false;
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
  } catch {
    return false; // no connection, or storage is blocked (without it a loop could not be stopped)
  }
  window.location.reload();
  return true;
}
