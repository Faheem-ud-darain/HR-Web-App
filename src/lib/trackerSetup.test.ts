import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forceUpdateAction, isMobileDevice, latestVersionIfBehind, TRACKER_DOWNLOAD_MACS, TRACKER_LATEST_EXTENSION_VERSION, TRACKER_LATEST_VERSION, TRACKER_MIN_VERSION } from './trackerSetup';

type Env = { ua: string; platform?: string; touch?: number; coarse?: boolean; hover?: boolean; capacitor?: boolean };

function setEnv({ ua, platform = '', touch = 0, coarse = false, hover = true, capacitor = false }: Env) {
  vi.stubGlobal('navigator', { userAgent: ua, platform, maxTouchPoints: touch });
  vi.stubGlobal('window', {
    Capacitor: capacitor ? { isNativePlatform: () => true } : undefined,
    matchMedia: (q: string) => ({ matches: q.includes('pointer: coarse') ? coarse : q.includes('hover: none') ? !hover : false }),
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('isMobileDevice (Pakistan manual shifts must never start from a phone or tablet)', () => {
  it('blocks the native app, phones and tablets', () => {
    setEnv({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148', capacitor: true });
    expect(isMobileDevice()).toBe(true);
    setEnv({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148' });
    expect(isMobileDevice()).toBe(true);
    setEnv({ ua: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/126 Safari/537.36' }); // Android tablet, no "Mobile"
    expect(isMobileDevice()).toBe(true);
  });

  it('blocks an iPad, which reports itself as a Mac', () => {
    setEnv({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', platform: 'MacIntel', touch: 5 });
    expect(isMobileDevice()).toBe(true);
  });

  it('blocks "Request desktop site" on an Android phone or tablet', () => {
    setEnv({ ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36', touch: 5, coarse: true, hover: false });
    expect(isMobileDevice()).toBe(true);
  });

  it('allows desktops, touch laptops and Chromebooks', () => {
    setEnv({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36' });
    expect(isMobileDevice()).toBe(false);
    setEnv({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', platform: 'MacIntel', touch: 0 });
    expect(isMobileDevice()).toBe(false);
    setEnv({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126', touch: 10 }); // touch laptop: fine pointer, can hover
    expect(isMobileDevice()).toBe(false);
    setEnv({ ua: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/126', touch: 10, coarse: true, hover: false });
    expect(isMobileDevice()).toBe(false);
    // 2-in-1 Windows laptop in tablet mode: touch-first pointer, but a Windows desktop UA
    setEnv({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126', touch: 10, coarse: true, hover: false });
    expect(isMobileDevice()).toBe(false);
  });
});

describe('latestVersionIfBehind', () => {
  const CHROMEBOOK = 'Chromebook / Chrome OS';

  it('names the latest desktop build for an agent that is older, and nothing once it is current', () => {
    expect(latestVersionIfBehind('24', 'Windows PC')).toBe(TRACKER_LATEST_VERSION);
    expect(latestVersionIfBehind('9', undefined)).toBe(TRACKER_LATEST_VERSION);
    expect(latestVersionIfBehind(TRACKER_LATEST_VERSION, 'Windows PC')).toBeNull();
    expect(latestVersionIfBehind('99', 'Mac')).toBeNull();
  });

  it('compares numbers, not text, so 9 is older than 25 and 100 is newer', () => {
    expect(latestVersionIfBehind('9')).toBe(TRACKER_LATEST_VERSION);
    expect(latestVersionIfBehind('100')).toBeNull();
  });

  it('a Chromebook is compared with the extension version, not the desktop one', () => {
    expect(latestVersionIfBehind('1.0.15', CHROMEBOOK)).toBe(TRACKER_LATEST_EXTENSION_VERSION);
    expect(latestVersionIfBehind('1.0.9', CHROMEBOOK)).toBe(TRACKER_LATEST_EXTENSION_VERSION);
    expect(latestVersionIfBehind(TRACKER_LATEST_EXTENSION_VERSION, CHROMEBOOK)).toBeNull();
  });

  it('a tracker that reports no version is not guessed at', () => {
    expect(latestVersionIfBehind(undefined, CHROMEBOOK)).toBeNull();
    expect(latestVersionIfBehind('', undefined)).toBeNull();
  });

  it('the latest build is never older than the minimum that is enforced', () => {
    expect(Number(TRACKER_LATEST_VERSION)).toBeGreaterThanOrEqual(Number(TRACKER_MIN_VERSION));
  });

  it('the "latest version" numbers are the versions that are really built (they were left behind at 25 for two releases)', () => {
    const root = path.resolve(__dirname, '../..');
    const agent = fs.readFileSync(path.join(root, 'tracker-agent/agent_gui.py'), 'utf8').match(/^APP_VERSION = "([\d.]+)"/m)![1];
    const extension = JSON.parse(fs.readFileSync(path.join(root, 'chrome-extension/manifest.json'), 'utf8')).version;
    expect(TRACKER_LATEST_VERSION).toBe(agent);
    expect(TRACKER_LATEST_EXTENSION_VERSION).toBe(extension);
  });

  it('every Mac download the portal offers is a file the build really publishes, one per processor type', () => {
    const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/build-tracker-agent.yml'), 'utf8');
    expect(TRACKER_DOWNLOAD_MACS.map(m => m.url.split('/').pop())).toEqual(['DelCargo_Tracker_Setup.dmg', 'DelCargo_Tracker_Setup-Intel.dmg']);
    for (const mac of TRACKER_DOWNLOAD_MACS) expect(workflow).toContain(String(mac.url.split('/').pop()));
    expect(workflow).toContain('macos-15-intel'); // the Intel build exists
  });
});

describe('forceUpdateAction', () => {
  it('sends the update command to a tracker that understands it (v31+) once a newer release exists', () => {
    expect(forceUpdateAction('31', undefined, '32').command).toBe('update');
    expect(forceUpdateAction('31', undefined, '31').command).toBeNull(); // nothing newer to install
  });
  it('restarts an older tracker so it finds the update itself', () => {
    expect(forceUpdateAction('30').command).toBe('restart');
    expect(forceUpdateAction('25').command).toBe('restart');
  });
  it('can do nothing for trackers that cannot take remote commands, are unknown, are Chromebooks, or are current', () => {
    expect(forceUpdateAction('24').command).toBeNull();
    expect(forceUpdateAction(undefined).command).toBeNull();
    expect(forceUpdateAction('29', 'Chromebook / Chrome OS').command).toBeNull();
    expect(forceUpdateAction(TRACKER_LATEST_VERSION).command).toBeNull();
    for (const v of ['24', undefined, TRACKER_LATEST_VERSION]) expect(forceUpdateAction(v).reason).toBeTruthy();
  });
});
