
import { DEFAULT_PB_URL } from './pbUrl';
import type { PbRow } from '@/lib/pbTypes';// Shared helpers for the DelCargo Tracker desktop agent's one-time setup
// code — used by both the HR/Admin Setup Agent modal (TrackingView.tsx)
// and the employee self-service setup card (employee/tracker/page.tsx), so
// the encoding logic only lives in one place.
//
// Format must stay in sync with decode_setup_code() in
// tracker-agent/agent_gui.py: base64url of JSON {"u": pocketbaseUrl,
// "t": agentToken}. The old "k" (Supabase anon key) field has been removed;
// PocketBase's public collections require no API key for reads/writes.

export const TRACKER_RELEASES_URL = 'https://github.com/Faheem-ud-darain/HR-Web-App/releases';

// Direct-download links to the actual installer files, instead of sending
// people to the GitHub Releases page and making them find/click the right
// asset themselves. GitHub's "/latest/download/<filename>" path always
// redirects to whichever release was published most recently (from the
// "tracker-agent-v*" tag build — see .github/workflows/build-tracker-agent.yml)
// and serves the file with a Content-Disposition: attachment header, so the
// browser starts downloading immediately instead of navigating to a page.
// Filenames must stay in sync with that workflow's release asset names.
export const TRACKER_DOWNLOAD_WINDOWS_URL = 'https://github.com/Faheem-ud-darain/HR-Web-App/releases/latest/download/DelCargo_Tracker_Setup.exe';
export const TRACKER_DOWNLOAD_MAC_URL = 'https://github.com/Faheem-ud-darain/HR-Web-App/releases/latest/download/DelCargo_Tracker_Setup.dmg';
export const TRACKER_DOWNLOAD_MAC_INTEL_URL = 'https://github.com/Faheem-ud-darain/HR-Web-App/releases/latest/download/DelCargo_Tracker_Setup-Intel.dmg';
export const TRACKER_DOWNLOAD_MAC_ZIP_URL = 'https://github.com/Faheem-ud-darain/HR-Web-App/releases/latest/download/DelCargo-Tracker-Mac.zip';
// The two Mac builds (the app cannot tell the browser's Mac apart: a browser reports an Intel Mac even on Apple Silicon), so both are offered.
export const TRACKER_DOWNLOAD_MACS = [
  { label: 'Download for Mac (Apple Silicon)', url: TRACKER_DOWNLOAD_MAC_URL },
  { label: 'Download for Mac (Intel)', url: TRACKER_DOWNLOAD_MAC_INTEL_URL },
] as const;
export const TRACKER_MAC_CHIP_HINT = 'Not sure which Mac you have? Apple menu > About This Mac: "Chip: Apple M…" is Apple Silicon, "Processor: Intel…" is Intel. Works on macOS 12 (Monterey) or newer.';
export const TRACKER_DOWNLOAD_CHROMEOS_URL = '/Delcargo_Chromebook_Tracker.zip';

// The minimum agent build employees must be running. When an employee's
// tracker heartbeat reports an agentVersion older than this, the web portal
// shows an "Update Required" banner on their Tracker Setup page, and
// HR/Admin sees an outdated-build badge in TrackingView. Bump this string
// whenever a new mandatory build ships (keep in sync with APP_VERSION in
// tracker-agent/agent_gui.py AND the git tag pushed to trigger the release).
// Bumped 6 -> 11: v10 and earlier shipped with the reason_text/deduction_text
// SyntaxError (fixed alongside the Start Shift/black-screenshot/orphan-shift/
// lingering-process fixes), and v11 adds the upload/capture jitter from
// staggered_screenshot_plan.md — both are worth pushing everyone onto.
// Bumped 11 -> 14: v14 adds lock-screen detection (skips capture instead of
// silently uploading a lock-screen image) and reports capture-health fields
// in every heartbeat (lastCaptureAt/lastCaptureError/isLocked/
// consecutiveCaptureFailures/captureEnabled) so HR/Admin's TrackingView can
// tell a genuinely-capturing tracker apart from one that's just "Connected"
// but producing nothing — this closes the exact exploit where employees on
// v11-v13 could sit at a lock screen for hours and still show as fully
// tracked. Everyone must be pushed onto v14+.
// Bumped 14 -> 16 (2026-08-19, explicit request): everyone must be pushed
// onto v16+. Keep in sync with MIN_SUPPORTED_VERSION in
// tracker-agent/agent_gui.py — that constant is the desktop app's own
// non-dismissible hard floor (sys.exit(1) below it), this one is what
// gates the web portal (Start Shift block in employee/page.tsx and the
// "Update Required" banners in TrackingView.tsx / employee/tracker/page.tsx).
// Bumped 16 -> 24 (2026-09-13, explicit request, plan 027 "migrate and
// retire"): the 8-signal tracker system moved from 8 hr_delcargo_store KV
// keys per employee onto one hr_tracker_signals row per employee — a hard
// breaking change with no dual-write transition period, so every agent
// below v24 must be forced to update rather than soft-rolled-out.
// Bumped 24 -> 30 (2026-12-08, explicit request): v30 is the first build that reports missing macOS permissions, which lets the portal
// refuse Start Shift when a Mac is not allowed to record the screen. Anything older cannot report that, so it must update.
export const TRACKER_MIN_VERSION = '30';

// The newest build of each tracker that has been released. Unlike TRACKER_MIN_VERSION this blocks nobody: it only lets the Tracker Health
// page say who has not updated yet. Move it with each release (desktop agent: APP_VERSION in tracker-agent/agent_gui.py; Chromebook:
// "version" in chrome-extension/manifest.json). Raise TRACKER_MIN_VERSION (and the agent's MIN_SUPPORTED_VERSION) only once nearly
// everyone is on the new build, because that forces the rest to stop and update.
export const TRACKER_LATEST_VERSION = '31';
export const TRACKER_LATEST_EXTENSION_VERSION = '1.0.18';

// Device label the Chromebook/Chrome extension reports in its heartbeat
// (see chrome-extension/background.js's handleHeartbeatTick) — used below
// to recognize it distinctly from the Windows/Mac desktop agent.
const CHROMEBOOK_DEVICE_LABEL = 'Chromebook / Chrome OS';

/**
 * Returns true when the connected tracker agent needs an update.
 * Compares component-by-component so "2" > "1.10" works correctly.
 * Returns false (no update needed) when version info is unavailable —
 * we don't want to false-alarm employees whose agents predate the
 * agentVersion heartbeat field (they'll appear as "unknown").
 *
 * Pass deviceLabel when available so the Chromebook/Chrome extension is
 * skipped entirely: it reports its own Chrome-extension manifest version
 * (semver-style, e.g. "1.0.12"), which is not on the same numbering scheme
 * as the desktop agent's flat incrementing APP_VERSION integer that
 * TRACKER_MIN_VERSION is calibrated against. Comparing them component-by-
 * component would misread "1.0.12" as older than "13" forever (1 < 13 on
 * the very first component) and permanently show "Update Required" for
 * every Chromebook, regardless of how current it actually is.
 */
export function needsTrackerUpdate(agentVersion: string | undefined, deviceLabel?: string): boolean {
  if (!agentVersion) return false; // pre-v6 agents don't send a version — don't alarm
  if (deviceLabel === CHROMEBOOK_DEVICE_LABEL) return false;
  const parse = (v: string) => v.split('.').map(n => parseInt(n, 10) || 0);
  const agent = parse(agentVersion);
  const min = parse(TRACKER_MIN_VERSION);
  for (let i = 0; i < Math.max(agent.length, min.length); i++) {
    const a = agent[i] ?? 0;
    const m = min[i] ?? 0;
    if (a < m) return true;
    if (a > m) return false;
  }
  return false; // equal — up to date
}

const versionParts = (v: string) => v.split('.').map(n => parseInt(n, 10) || 0);
const isOlder = (a: string, b: string): boolean => {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
};

// First desktop build that understands the "update" command (download and prompt now), and the first that understands any remote
// command at all ("restart" and "reconnect", v25). Older builds ignore commands they do not know.
export const TRACKER_FORCE_UPDATE_MIN_VERSION = '31';
export const TRACKER_REMOTE_COMMANDS_MIN_VERSION = '25';

/**
 * What the "Force Update" button should send to this tracker, and what will actually happen:
 * - 'update'  : the tracker (v31+) checks for the newest release now, downloads it and shows its restart prompt.
 * - 'restart' : an older tracker (v25-v30) cannot be told to update, but it reopens and, a few minutes later, finds the update
 *               itself (its own startup check), then shows the same prompt.
 * - null      : nothing can be done remotely: an unknown version, a build older than v25, a Chromebook (the extension updates
 *               through Chrome), or a tracker that is already on the newest version.
 */
export function forceUpdateAction(agentVersion: string | undefined, deviceLabel?: string, latest: string = TRACKER_LATEST_VERSION): { command: 'update' | 'restart' | null; reason?: string } {
  if (!agentVersion) return { command: null, reason: 'This tracker has not reported its version, so it may be too old to take a remote command. Ask the employee to install the latest version.' };
  if (deviceLabel === CHROMEBOOK_DEVICE_LABEL) return { command: null, reason: 'The Chromebook extension updates itself through Chrome.' };
  if (!isOlder(agentVersion, latest)) return { command: null, reason: 'This tracker is already on the newest version.' };
  if (isOlder(agentVersion, TRACKER_REMOTE_COMMANDS_MIN_VERSION)) return { command: null, reason: 'This tracker is too old to take remote commands. Ask the employee to install the latest version.' };
  return { command: isOlder(agentVersion, TRACKER_FORCE_UPDATE_MIN_VERSION) ? 'restart' : 'update' };
}

/**
 * The newest version this tracker could be running, when it is running an older one; null when it is up to date. The Chromebook extension
 * and the desktop agent are numbered differently, so each is compared with its own latest. A tracker that reports no version (a very old
 * build) is not guessed at.
 */
export function latestVersionIfBehind(agentVersion: string | undefined, deviceLabel?: string): string | null {
  if (!agentVersion) return null;
  const latest = deviceLabel === CHROMEBOOK_DEVICE_LABEL ? TRACKER_LATEST_EXTENSION_VERSION : TRACKER_LATEST_VERSION;
  return isOlder(agentVersion, latest) ? latest : null;
}

/** Best-effort OS guess from the browser, used only to default which
 * download button we highlight — all are always shown regardless. */
export function detectOS(): 'windows' | 'mac' | 'cros' | 'other' {
  if (typeof navigator === 'undefined') return 'other';
  const ua = (navigator.userAgent || '').toLowerCase();
  if (ua.includes('cros')) return 'cros';
  if (ua.includes('win')) return 'windows';
  if (ua.includes('mac')) return 'mac';
  return 'other';
}

/** True when this code is running inside the Capacitor-wrapped native
 * mobile app (Android/iOS — see capacitor.config.ts), as opposed to a
 * regular desktop/mobile web browser. Same detection PocketBase's own
 * client uses (src/lib/pocketbase.ts) to pick its API URL — kept as a
 * separate export here since it's also needed for UI-only decisions
 * (e.g. blocking manual shift start when screen tracking is required,
 * since the desktop tracker agent can never run on a phone). */
export function isNativeMobileApp(): boolean {
  return typeof window !== 'undefined' && !!(window as unknown as PbRow).Capacitor?.isNativePlatform?.();
}

// Broader than isNativeMobileApp above — that one only catches the
// Capacitor-wrapped app. This also catches a phone/tablet's regular
// mobile BROWSER (Safari/Chrome hitting the site directly by URL), which
// isNativeMobileApp completely misses since it looks like any other
// browser tab from the page's point of view. Added 2026-09-04: an
// employee was able to manually Start Shift from a phone's mobile
// browser with no tracker running and no warning at all — the
// mobile-blocked gate in employee/page.tsx only ever checked
// isNativeMobileApp(), so a phone browser sailed straight through it.
// Explicit product decision as of that fix: manual Start Shift is
// disallowed from ANY mobile device (browser or native app), regardless
// of whether screen tracking is even enabled for that employee — not
// just when a desktop tracker would otherwise be required.
/** Automatic GPS attendance is iPhone/iPad only for now (Android has not been tested on real phones). Remove this one check to switch Android on. */
export function isAndroidDevice(): boolean {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '');
}

export function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativeMobileApp()) return true;
  const ua = navigator.userAgent || (navigator as unknown as { vendor?: string }).vendor || '';
  if (/android|iphone|ipad|ipod|iemobile|blackberry|opera mini|mobile/i.test(ua)) return true;
  // iPadOS 13+ deliberately reports as desktop Safari ("Macintosh") in its
  // UA string but is still a tablet — multi-touch is the tell a real Mac
  // laptop/desktop won't have.
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1) return true;
  // "Request desktop site" on an Android phone/tablet (and Samsung DeX-style modes) reports a
  // plain Linux/desktop UA, so the checks above miss it. The tell is a touch-first device: the
  // primary pointer is coarse and nothing can hover. A touch Chromebook or Windows touch laptop
  // still has a fine, hover-capable primary pointer, so it is not caught here.
  // A Windows UA is never an Android phone/tablet, and a 2-in-1 laptop in tablet mode reports the same touch-first pointer.
  // Product decision (accepted trade-off): the browser gives no signal that tells a Windows tablet from a 2-in-1 laptop in
  // tablet mode, so both pass as desktop. A Windows tablet can still only start a shift with the Windows tracker running and
  // reporting (the tracker gates still apply), and a phone or iPad is still caught above. Wrongly blocking real laptops
  // was the bigger problem.
  if (!/cros|windows nt/i.test(ua) && (navigator.maxTouchPoints || 0) > 0 && typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(pointer: coarse)').matches && window.matchMedia('(hover: none)').matches) return true;
    } catch { /* matchMedia unavailable — fall through */ }
  }
  return false;
}

/** The PocketBase server URL used by both the web app and tracker agents.
 * Now HTTPS via pb.delcargo.us (Caddy reverse proxy in front of PocketBase)
 * instead of the old bare HTTP IP — see src/lib/pocketbase.ts for the full
 * story on why that mattered. */
export const POCKETBASE_URL = DEFAULT_PB_URL;

export function encodeSetupCode(url: string, token: string): string {
  const json = JSON.stringify({ u: url, t: token });
  if (typeof window === 'undefined') return '';
  // Use TextEncoder to handle UTF-8 safely instead of deprecated unescape()
  const utf8Bytes = new TextEncoder().encode(json);
  const binaryString = Array.from(utf8Bytes).map(byte => String.fromCharCode(byte)).join('');
  const b64 = window.btoa(binaryString);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Returns the PocketBase server URL for tracker agent setup. No anon key needed. */
export function getPocketBaseConfig(): { url: string } {
  return {
    url: POCKETBASE_URL,
  };
}
